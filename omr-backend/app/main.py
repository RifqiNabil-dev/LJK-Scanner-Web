import asyncio
import base64
from contextlib import asynccontextmanager
from datetime import datetime
import json
import logging
import os
from pathlib import Path
import secrets
import tempfile
import time
from typing import Dict, List, Literal
import uuid

import cv2
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, field_validator, model_validator

from app.ai_grader import (
    AiGradedItem,
    RubricItem,
    build_extract_key_prompt,
    build_grading_prompt,
    extract_answer_key_from_image,
    extract_student_identity_from_header,
    grade_sheet_with_ai,
    is_ai_enabled,
    normalize_extracted_key,
    normalize_graded_draft,
    summarize_ai_grades,
)
from app.database import BASE_DIR, WIB, get_db, init_db, is_turso_enabled, now_wib_str
from app.feature_align import align_to_template
from app.gemini_browser import GeminiWebScanner, ScanType
from app.image_loader import load_image_from_bytes
from app.live_sync import live_sync
from app.omr_reader import grade_aligned_ljk
from app.rate_limit import limit_requests, rate_limiter

logger = logging.getLogger("omr-backend")
if not logger.handlers:
    _handler = logging.StreamHandler()
    _handler.setFormatter(logging.Formatter("%(levelname)s: %(message)s"))
    logger.addHandler(_handler)
logger.setLevel(logging.INFO)
logger.propagate = False

TEMPLATE_IMG_PATH = BASE_DIR / "templates" / "master_template.jpg"
CONFIG_PATH = BASE_DIR / "templates" / "ljk_config.json"
SCANS_DIR = BASE_DIR / "storage" / "scans"

IS_PROD = os.getenv("APP_ENV", "production").strip().lower() == "production"
SAVE_SCAN_IMAGES = os.getenv("SAVE_SCAN_IMAGES", "false").strip().lower() in {
    "1",
    "true",
    "yes",
}
SCAN_IMAGE_RETENTION_DAYS = max(1, int(os.getenv("SCAN_IMAGE_RETENTION_DAYS", "30")))
WORKSPACE_REGISTRATION_PIN = os.getenv("WORKSPACE_REGISTRATION_PIN", "").strip()
AI_GLOBAL_DAILY_LIMIT = max(1, int(os.getenv("AI_GLOBAL_DAILY_LIMIT", "500")))
AI_WORKSPACE_HOURLY_LIMIT = max(1, int(os.getenv("AI_WORKSPACE_HOURLY_LIMIT", "100")))
USE_GEMINI_WEB = os.getenv("USE_GEMINI_WEB", "false").strip().lower() in {
    "1",
    "true",
    "yes",
}
gemini_web_scanner: GeminiWebScanner | None = None
RAW_ALLOWED_ORIGINS = os.getenv(
    "ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
)
ALLOWED_ORIGINS = [
    origin.strip().rstrip("/")
    for origin in RAW_ALLOWED_ORIGINS.split(",")
    if origin.strip()
]

# 32 karakter jelas tanpa 0/O/1/I; 6 karakter => 32^6 = 1.073.741.824 kombinasi per prefix
CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_SUFFIX_LENGTH = 6
MAX_CODE_GENERATION_ATTEMPTS = 20

MAX_UPLOAD_BYTES = 15 * 1024 * 1024  # 15 MB
ALLOWED_UPLOAD_CONTENT_TYPES = {
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/heic",
    "image/heif",
    "image/webp",
    "",
}
VALID_OPTIONS = {"A", "B", "C", "D", "E"}
MAX_QUESTIONS = 200
MAX_AI_RUBRIC_ITEMS = 100

ExamType = Literal["omr", "ai_vision"]


def cleanup_old_scan_images(max_age_days: int = SCAN_IMAGE_RETENTION_DAYS) -> None:
    if not SCANS_DIR.exists():
        return
    cutoff = time.time() - (max_age_days * 86_400)
    for item in SCANS_DIR.glob("*.jpg"):
        try:
            if item.is_file() and item.stat().st_mtime < cutoff:
                item.unlink(missing_ok=True)
        except OSError:
            pass


def cleanup_stale_temp_scan_files() -> None:
    """Bersihkan residu file sementara ljk_*.jpg di temp dir pasca crash/mati listrik."""
    temp_root = Path(tempfile.gettempdir())
    for pattern in ("ljk_answer_key_*.jpg", "ljk_student_*.jpg"):
        for item in temp_root.glob(pattern):
            try:
                if item.is_file() and not item.is_symlink():
                    item.unlink(missing_ok=True)
            except OSError:
                pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global gemini_web_scanner
    init_db()
    cleanup_stale_temp_scan_files()
    if SAVE_SCAN_IMAGES:
        SCANS_DIR.mkdir(parents=True, exist_ok=True)
        cleanup_old_scan_images()
    if USE_GEMINI_WEB:
        gemini_web_scanner = GeminiWebScanner()
        try:
            await gemini_web_scanner.start()
            await gemini_web_scanner._check_logged_in()
        except Exception as exc:
            logger.exception("Gagal menginisialisasi GeminiWebScanner saat boot; fallback ke AI Studio")
            gemini_web_scanner.is_logged_in = False
            await gemini_web_scanner.notify_fallback(
                f"Gagal menjalankan browser Gemini Web saat boot: {exc}"
            )
    logger.info(
        "LJK OMR Engine dimulai (database=%s, use_gemini_web=%s, gemini_web_logged_in=%s, ai_studio_ready=%s, save_scan_images=%s, invite_pin=%s)",
        "turso" if is_turso_enabled() else "sqlite",
        USE_GEMINI_WEB,
        bool(gemini_web_scanner and gemini_web_scanner.is_logged_in),
        is_ai_enabled(),
        SAVE_SCAN_IMAGES,
        bool(WORKSPACE_REGISTRATION_PIN),
    )
    try:
        yield
    finally:
        if gemini_web_scanner is not None:
            await gemini_web_scanner.stop()
            gemini_web_scanner = None
        live_sync.shutdown()


app = FastAPI(
    title="LJK OMR Engine",
    version="1.4.0",
    lifespan=lifespan,
    docs_url=None if IS_PROD else "/docs",
    redoc_url=None if IS_PROD else "/redoc",
    openapi_url=None if IS_PROD else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "X-Teacher-Code"],
    expose_headers=["X-Scanner-Engine", "X-Scanner-Fallback"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    if request.url.path.startswith(
        ("/exams", "/results", "/scan", "/ai", "/workspaces", "/scanner", "/api/scanner")
    ):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


class ExamCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    class_name: str = Field(..., min_length=1, max_length=60)
    exam_type: ExamType = "omr"
    answer_key: Dict[str, str] = Field(default_factory=dict)
    rubric: List[RubricItem] = Field(default_factory=list)

    @field_validator("title", "class_name")
    @classmethod
    def validate_non_empty_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Kolom tidak boleh kosong.")
        return cleaned

    @model_validator(mode="after")
    def validate_by_exam_type(self) -> "ExamCreate":
        if self.exam_type == "omr":
            if not self.answer_key:
                raise ValueError("Kunci jawaban wajib diisi untuk ujian OMR.")
            if len(self.answer_key) > MAX_QUESTIONS:
                raise ValueError(f"Maksimal {MAX_QUESTIONS} soal per ujian.")
            cleaned: Dict[str, str] = {}
            for q_num, opt in self.answer_key.items():
                if not q_num.isdigit() or not (1 <= int(q_num) <= MAX_QUESTIONS):
                    raise ValueError(f"Nomor soal tidak valid: {q_num}")
                upper_opt = opt.strip().upper()
                if upper_opt not in VALID_OPTIONS:
                    raise ValueError(f"Opsi jawaban tidak valid pada soal {q_num}.")
                cleaned[q_num] = upper_opt
            self.answer_key = cleaned
            self.rubric = []
        else:
            if not self.rubric:
                raise ValueError(
                    "Rubrik kunci jawaban wajib diisi untuk ujian Lembar Asesmen AI."
                )
            if len(self.rubric) > MAX_AI_RUBRIC_ITEMS:
                raise ValueError(
                    f"Maksimal {MAX_AI_RUBRIC_ITEMS} soal per lembar asesmen AI."
                )
            seen = set()
            for item in self.rubric:
                if item.number in seen:
                    raise ValueError(f"Nomor soal duplikat pada rubrik: {item.number}")
                seen.add(item.number)
            self.answer_key = {}
        return self


class WorkspaceCreate(BaseModel):
    teacher_name: str = Field(..., min_length=1, max_length=80)
    registration_pin: str = Field(default="", max_length=64)

    @field_validator("teacher_name")
    @classmethod
    def validate_teacher_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Nama guru wajib diisi.")
        return cleaned


class ConfirmAiResultPayload(BaseModel):
    student_identifier: str = Field(..., min_length=1, max_length=120)
    items: List[AiGradedItem] = Field(..., min_length=1, max_length=MAX_AI_RUBRIC_ITEMS)
    draft_id: str | None = Field(default=None, max_length=64)

    @field_validator("student_identifier")
    @classmethod
    def clean_student_identifier(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Nama atau identitas siswa wajib diisi.")
        return cleaned


class DiscardDraftPayload(BaseModel):
    draft_id: str | None = Field(default=None, max_length=64)


def require_workspace(
    x_teacher_code: str = Header(..., alias="X-Teacher-Code"),
) -> str:
    code = x_teacher_code.strip().upper()
    if not code or len(code) > 32:
        raise HTTPException(status_code=401, detail="Header X-Teacher-Code wajib diisi.")

    with get_db() as db:
        row = db.fetch_one(
            "SELECT code FROM workspaces WHERE code = ?",
            (code,),
        )

    if not row:
        raise HTTPException(
            status_code=403,
            detail="Kode ruang kerja tidak valid atau tidak terdaftar.",
        )
    return code


def enforce_ai_budget(teacher_code: str = Depends(require_workspace)) -> str:
    rate_limiter.check(
        "ai_global:day",
        AI_GLOBAL_DAILY_LIMIT,
        window_seconds=86_400,
        detail="Batas kuota harian AI server telah tercapai. Coba lagi besok.",
    )
    rate_limiter.check(
        f"ai_ws_hour:{teacher_code}",
        AI_WORKSPACE_HOURLY_LIMIT,
        window_seconds=3_600,
        detail="Batas pemindaian AI per jam untuk ruang kerja ini tercapai. Tunggu beberapa saat.",
    )
    return teacher_code


async def read_limited_upload(
    file: UploadFile, max_bytes: int = MAX_UPLOAD_BYTES
) -> bytes:
    content_type = (file.content_type or "").split(";")[0].strip().lower()
    if content_type not in ALLOWED_UPLOAD_CONTENT_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Tipe file tidak didukung. Unggah foto JPG, PNG, HEIC, atau WEBP.",
        )

    chunks = []
    total = 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail="Ukuran foto melebihi batas maksimal 15 MB.",
            )
        chunks.append(chunk)

    if total == 0:
        raise HTTPException(status_code=400, detail="File gambar kosong.")

    return b"".join(chunks)


def encode_upright_jpeg(file_bytes: bytes, quality: int = 95) -> bytes:
    photo_bgr = load_image_from_bytes(file_bytes)
    ok, buf = cv2.imencode(".jpg", photo_bgr, [cv2.IMWRITE_JPEG_QUALITY, quality])
    if not ok:
        raise RuntimeError("Gagal mengonversi gambar ke format JPEG.")
    return buf.tobytes()


def encode_ai_preview_and_header_jpeg(
    file_bytes: bytes,
    ai_quality: int = 95,
    preview_quality: int = 75,
    header_crop_ratio: float = 0.25,
) -> tuple[bytes, bytes, bytes]:
    photo_bgr = load_image_from_bytes(file_bytes)
    ok_ai, ai_buf = cv2.imencode(".jpg", photo_bgr, [cv2.IMWRITE_JPEG_QUALITY, ai_quality])
    if not ok_ai:
        raise RuntimeError("Gagal mengonversi gambar ke format JPEG.")
    ok_prev, prev_buf = cv2.imencode(
        ".jpg", photo_bgr, [cv2.IMWRITE_JPEG_QUALITY, preview_quality]
    )
    ai_bytes = ai_buf.tobytes()
    preview_bytes = prev_buf.tobytes() if ok_prev else ai_bytes

    height = photo_bgr.shape[0]
    crop_h = max(min(height, 120), int(height * header_crop_ratio))
    header_bgr = photo_bgr[:crop_h, :]
    ok_hdr, hdr_buf = cv2.imencode(".jpg", header_bgr, [cv2.IMWRITE_JPEG_QUALITY, ai_quality])
    header_bytes = hdr_buf.tobytes() if ok_hdr else ai_bytes
    return ai_bytes, preview_bytes, header_bytes


@app.get("/")
def health_check():
    return {"status": "online"}


@app.get(
    "/scanner/status",
    dependencies=[Depends(limit_requests("scanner_status", max_requests=60, window_seconds=60))],
)
@app.get(
    "/api/scanner/status",
    dependencies=[Depends(limit_requests("scanner_status", max_requests=60, window_seconds=60))],
)
def get_scanner_status():
    web_logged_in = bool(
        USE_GEMINI_WEB
        and gemini_web_scanner is not None
        and gemini_web_scanner.is_browser_healthy
    )
    if web_logged_in:
        return {
            "status": "online",
            "active_engine": "gemini_web",
            "is_fallback": False,
            "message": "Mesin utama Gemini App aktif dan siap memindai.",
        }
    if USE_GEMINI_WEB:
        return {
            "status": "online",
            "active_engine": "ai_studio",
            "is_fallback": True,
            "message": "Sesi Gemini App terputus — menggunakan model cadangan AI Studio.",
        }
    return {
        "status": "online",
        "active_engine": "ai_studio",
        "is_fallback": False,
        "message": "Mesin pemindai Google AI Studio aktif.",
    }


def _is_any_ai_engine_configured() -> bool:
    return USE_GEMINI_WEB or is_ai_enabled()


async def _scan_via_gemini_web(
    jpeg_bytes: bytes,
    prompt: str,
    scan_type: ScanType,
    session_key: str | None = None,
) -> dict:
    if gemini_web_scanner is None:
        raise RuntimeError("GeminiWebScanner tidak aktif di server.")

    tmp_path: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            prefix=f"ljk_{scan_type}_", suffix=".jpg", delete=False
        ) as tmp_file:
            tmp_file.write(jpeg_bytes)
            tmp_path = tmp_file.name
        return await gemini_web_scanner.scan_image(
            image_path=tmp_path,
            prompt=prompt,
            scan_type=scan_type,
            session_key=session_key,
        )
    finally:
        if tmp_path:
            try:
                Path(tmp_path).unlink(missing_ok=True)
            except OSError:
                pass


@app.post(
    "/workspaces",
    dependencies=[Depends(limit_requests("create_workspace", max_requests=5, window_seconds=60))],
)
def create_workspace(payload: WorkspaceCreate):
    if WORKSPACE_REGISTRATION_PIN:
        provided_pin = payload.registration_pin.strip()
        if not provided_pin or not secrets.compare_digest(
            provided_pin, WORKSPACE_REGISTRATION_PIN
        ):
            raise HTTPException(
                status_code=403,
                detail="Kode undangan tidak valid. Hubungi admin untuk mendapatkan kode undangan.",
            )

    clean_name = "".join(c for c in payload.teacher_name.upper() if c.isalpha())[:6] or "GURU"

    with get_db() as db:
        code = None
        for _ in range(MAX_CODE_GENERATION_ATTEMPTS):
            suffix = "".join(
                secrets.choice(CODE_ALPHABET) for _ in range(CODE_SUFFIX_LENGTH)
            )
            candidate = f"{clean_name}-{suffix}"
            exists = db.fetch_one(
                "SELECT 1 FROM workspaces WHERE code = ?", (candidate,)
            )
            if not exists:
                code = candidate
                break

        if code is None:
            raise HTTPException(
                status_code=503,
                detail="Gagal menghasilkan kode ruang kerja unik. Silakan coba lagi.",
            )

        db.execute(
            "INSERT INTO workspaces (code, teacher_name, created_at) VALUES (?, ?, ?)",
            (code, payload.teacher_name, now_wib_str()),
        )
        db.commit()

    return {"code": code, "teacher_name": payload.teacher_name}


@app.get(
    "/workspaces/{code}",
    dependencies=[Depends(limit_requests("verify_workspace", max_requests=10, window_seconds=60))],
)
def verify_workspace(code: str):
    normalized = code.strip().upper()
    if not normalized or len(normalized) > 32:
        raise HTTPException(status_code=404, detail="Kode guru tidak ditemukan.")

    with get_db() as db:
        row = db.fetch_one(
            "SELECT code, teacher_name FROM workspaces WHERE code = ?",
            (normalized,),
        )

    if not row:
        raise HTTPException(status_code=404, detail="Kode guru tidak ditemukan.")
    return row


@app.post(
    "/ai/extract-key",
    dependencies=[Depends(limit_requests("ai_extract_key", max_requests=10, window_seconds=60))],
)
async def ai_extract_key(
    response: Response,
    file: UploadFile = File(...),
    teacher_code: str = Depends(require_workspace),
):
    if not _is_any_ai_engine_configured():
        raise HTTPException(
            status_code=503,
            detail="Layanan koreksi AI belum dikonfigurasi di server.",
        )

    file_bytes = await read_limited_upload(file)
    try:
        jpeg_bytes = await asyncio.to_thread(encode_upright_jpeg, file_bytes)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Gagal memproses gambar kunci jawaban")
        raise HTTPException(
            status_code=500,
            detail="Gagal membaca format foto kunci jawaban. Coba foto ulang.",
        ) from exc
    finally:
        del file_bytes

    enforce_ai_budget(teacher_code)

    engine_used = "ai_studio"
    is_fallback = False
    extracted = None

    if USE_GEMINI_WEB and gemini_web_scanner is not None:
        try:
            web_prompt = build_extract_key_prompt(include_json_schema=True)
            raw_web = await _scan_via_gemini_web(
                jpeg_bytes, web_prompt, scan_type="answer_key"
            )
            extracted = normalize_extracted_key(raw_web)
            engine_used = "gemini_web"
            is_fallback = False
        except Exception as web_exc:
            logger.warning(
                "Ekstraksi kunci via Gemini Web gagal, beralih ke AI Studio: %s",
                web_exc,
            )
            await gemini_web_scanner.notify_fallback(
                f"Ekstraksi kunci via Gemini Web gagal: {web_exc}"
            )
            if not is_ai_enabled():
                raise HTTPException(
                    status_code=503,
                    detail="Sesi Gemini App tidak tersedia dan cadangan AI Studio belum dikonfigurasi.",
                ) from web_exc
            is_fallback = True

    if extracted is None:
        try:
            extracted = await asyncio.to_thread(extract_answer_key_from_image, jpeg_bytes)
            engine_used = "ai_studio"
            if USE_GEMINI_WEB:
                is_fallback = True
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Kesalahan saat mengekstrak kunci jawaban dengan AI")
            if "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc):
                raise HTTPException(
                    status_code=429,
                    detail="Kuota AI sementara penuh. Tunggu 1 menit lalu coba lagi.",
                ) from exc
            raise HTTPException(
                status_code=500,
                detail="Gagal mengekstrak kunci jawaban dari foto. Pastikan tulisan terlihat jelas lalu coba lagi.",
            ) from exc

    response.headers["X-Scanner-Engine"] = engine_used
    response.headers["X-Scanner-Fallback"] = "true" if is_fallback else "false"
    return {
        **extracted.model_dump(),
        "engine_used": engine_used,
        "is_fallback": is_fallback,
    }


@app.post(
    "/exams",
    dependencies=[Depends(limit_requests("create_exam", max_requests=20, window_seconds=60))],
)
def create_exam(
    exam: ExamCreate,
    teacher_code: str = Depends(require_workspace),
):
    rubric_payload = (
        json.dumps([item.model_dump() for item in exam.rubric], ensure_ascii=False)
        if exam.exam_type == "ai_vision"
        else None
    )

    created_at_wib = now_wib_str()

    with get_db() as db:
        inserted = db.fetch_one(
            """
            INSERT INTO exams (teacher_code, title, class_name, exam_type, answer_key, rubric_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            RETURNING id, created_at
            """,
            (
                teacher_code,
                exam.title,
                exam.class_name,
                exam.exam_type,
                json.dumps(exam.answer_key),
                rubric_payload,
                created_at_wib,
            ),
        )
        db.commit()

    return {
        "id": inserted["id"] if inserted else None,
        "title": exam.title,
        "class_name": exam.class_name,
        "exam_type": exam.exam_type,
        "created_at": inserted["created_at"] if inserted else created_at_wib,
        "message": "Ujian berhasil dibuat",
    }


@app.get(
    "/exams",
    dependencies=[Depends(limit_requests("list_exams", max_requests=60, window_seconds=60))],
)
def list_exams(teacher_code: str = Depends(require_workspace)):
    with get_db() as db:
        return db.fetch_all(
            """
            SELECT id, title, class_name, COALESCE(exam_type, 'omr') AS exam_type, created_at
            FROM exams
            WHERE teacher_code = ?
            ORDER BY id DESC
            """,
            (teacher_code,),
        )


def _fetch_owned_exam(exam_id: int, teacher_code: str) -> dict | None:
    with get_db() as db:
        return db.fetch_one(
            "SELECT * FROM exams WHERE id = ? AND teacher_code = ?",
            (exam_id, teacher_code),
        )


def _process_omr_pipeline(
    exam_id: int,
    cleaned_student: str,
    file_bytes: bytes,
    answer_key: dict,
) -> dict:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    template_bgr = cv2.imread(str(TEMPLATE_IMG_PATH))
    if template_bgr is None:
        raise RuntimeError("Gagal membaca file template OMR.")

    photo_bgr = load_image_from_bytes(file_bytes)
    aligned_bgr = align_to_template(
        photo_bgr,
        template_bgr,
        config["target_width"],
        config["target_height"],
    )
    graded = grade_aligned_ljk(aligned_bgr, config, answer_key)

    saved_path_str = ""
    if SAVE_SCAN_IMAGES:
        timestamp = datetime.now(WIB).strftime("%Y%m%d_%H%M%S")
        filename = f"exam_{exam_id}_{timestamp}_{uuid.uuid4().hex[:8]}.jpg"
        SCANS_DIR.mkdir(parents=True, exist_ok=True)
        scans_root = SCANS_DIR.resolve()
        save_path = (scans_root / filename).resolve()
        if not save_path.is_relative_to(scans_root):
            raise HTTPException(status_code=400, detail="Path penyimpanan tidak valid.")

        cv2.imwrite(str(save_path), graded["overlay_image"], [cv2.IMWRITE_JPEG_QUALITY, 80])
        saved_path_str = str(save_path)

    with get_db() as db:
        inserted = db.fetch_one(
            """
            INSERT INTO scan_results
            (exam_id, student_identifier, score, correct_count, wrong_count, ambiguous_count, answers_json, image_path, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            RETURNING id
            """,
            (
                exam_id,
                cleaned_student,
                graded["score"],
                graded["correct_count"],
                graded["wrong_count"],
                graded["ambiguous_count"],
                json.dumps(graded["details"]),
                saved_path_str,
                now_wib_str(),
            ),
        )
        db.commit()

    result_id = inserted["id"] if inserted else None
    _, buffer = cv2.imencode(
        ".jpg", graded["overlay_image"], [cv2.IMWRITE_JPEG_QUALITY, 75]
    )
    preview_b64 = base64.b64encode(buffer).decode("utf-8")

    return {
        "result_id": result_id,
        "student_identifier": cleaned_student,
        "score": graded["score"],
        "correct_count": graded["correct_count"],
        "wrong_count": graded["wrong_count"],
        "ambiguous_count": graded["ambiguous_count"],
        "details": graded["details"],
        "preview_image_base64": f"data:image/jpeg;base64,{preview_b64}",
    }


@app.post(
    "/scan/{exam_id}",
    dependencies=[Depends(limit_requests("scan_ljk", max_requests=30, window_seconds=60))],
)
async def scan_ljk(
    exam_id: int,
    student_identifier: str = Form("Tanpa Nama"),
    file: UploadFile = File(...),
    teacher_code: str = Depends(require_workspace),
):
    if not TEMPLATE_IMG_PATH.exists() or not CONFIG_PATH.exists():
        raise HTTPException(
            status_code=503,
            detail="Konfigurasi template OMR belum tersedia di server.",
        )

    cleaned_student = student_identifier.strip()[:120] or "Tanpa Nama"
    exam = await asyncio.to_thread(_fetch_owned_exam, exam_id, teacher_code)

    if not exam:
        raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

    if (exam.get("exam_type") or "omr") != "omr":
        raise HTTPException(
            status_code=400,
            detail="Ujian ini menggunakan mode Lembar Asesmen AI, bukan OMR bulatan.",
        )

    file_bytes = await read_limited_upload(file)

    try:
        answer_key = json.loads(exam["answer_key"])
        response_payload = await asyncio.to_thread(
            _process_omr_pipeline, exam_id, cleaned_student, file_bytes, answer_key
        )
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Kesalahan pemrosesan gambar LJK (exam_id=%s)", exam_id)
        raise HTTPException(
            status_code=500,
            detail="Terjadi kesalahan internal saat memproses gambar LJK.",
        ) from exc

    draft_id = live_sync.publish_scan(
        teacher_code, exam_id, "omr_result", response_payload
    )
    return {**response_payload, "draft_id": draft_id}


@app.post(
    "/scan-ai/{exam_id}",
    dependencies=[Depends(limit_requests("scan_ai", max_requests=20, window_seconds=60))],
)
async def scan_ai_sheet(
    exam_id: int,
    response: Response,
    student_identifier: str = Form(""),
    file: UploadFile = File(...),
    teacher_code: str = Depends(require_workspace),
):
    if not _is_any_ai_engine_configured():
        raise HTTPException(
            status_code=503,
            detail="Layanan koreksi AI belum dikonfigurasi di server.",
        )

    exam = await asyncio.to_thread(_fetch_owned_exam, exam_id, teacher_code)

    if not exam:
        raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

    if (exam.get("exam_type") or "omr") != "ai_vision":
        raise HTTPException(
            status_code=400,
            detail="Ujian ini menggunakan mode LJK Bulatan (OMR), bukan Lembar Asesmen AI.",
        )

    raw_rubric = json.loads(exam.get("rubric_json") or "[]")
    rubric = [RubricItem.model_validate(item) for item in raw_rubric]
    if not rubric:
        raise HTTPException(
            status_code=422, detail="Rubrik kunci jawaban ujian ini kosong."
        )

    file_bytes = await read_limited_upload(file)
    try:
        ai_jpeg_bytes, preview_jpeg_bytes, header_jpeg_bytes = await asyncio.to_thread(
            encode_ai_preview_and_header_jpeg, file_bytes
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Gagal memproses gambar lembar siswa (exam_id=%s)", exam_id)
        raise HTTPException(
            status_code=500,
            detail="Gagal membaca format foto lembar jawaban. Coba foto ulang.",
        ) from exc
    finally:
        del file_bytes

    enforce_ai_budget(teacher_code)

    engine_used = "ai_studio"
    is_fallback = False
    draft = None
    header_identity_override: tuple[str, str] | None = None

    if USE_GEMINI_WEB and gemini_web_scanner is not None:
        # Jalankan pembacaan nama di header (25% atas) secara paralel via AI Studio MEDIA_RESOLUTION_HIGH
        # tanpa memengaruhi koreksi jawaban di Gemini Web dan tanpa menambah waktu tunggu.
        header_task: asyncio.Task[tuple[str, str]] | None = None
        if is_ai_enabled() and not student_identifier.strip():
            header_task = asyncio.create_task(
                asyncio.to_thread(extract_student_identity_from_header, header_jpeg_bytes)
            )

        try:
            web_prompt = build_grading_prompt(
                rubric,
                include_json_schema=True,
                skip_header_identity=header_task is not None,
            )
            raw_web = await _scan_via_gemini_web(
                ai_jpeg_bytes,
                web_prompt,
                scan_type="student",
                session_key=f"{teacher_code}:{exam_id}",
            )
            draft = normalize_graded_draft(raw_web, rubric)
            engine_used = "gemini_web"
            is_fallback = False

            if header_task is not None:
                try:
                    header_identity_override = await asyncio.wait_for(
                        header_task, timeout=5.0
                    )
                    logger.info(
                        "Identitas header paralel (AI Studio): nama='%s', nomor='%s'",
                        header_identity_override[0],
                        header_identity_override[1],
                    )
                except Exception as hdr_exc:
                    logger.info(
                        "Pembacaan nama header via AI Studio dilewati (%s); memakai hasil Gemini Web.",
                        type(hdr_exc).__name__,
                    )
        except Exception as web_exc:
            if header_task is not None:
                if not header_task.done():
                    header_task.cancel()
                else:
                    try:
                        header_task.exception()
                    except BaseException:
                        pass
            logger.warning(
                "Koreksi AI via Gemini Web gagal (exam_id=%s), beralih ke AI Studio: %s",
                exam_id,
                web_exc,
            )
            await gemini_web_scanner.notify_fallback(
                f"Koreksi lembar siswa via Gemini Web gagal: {web_exc}"
            )
            if not is_ai_enabled():
                raise HTTPException(
                    status_code=503,
                    detail="Sesi Gemini App tidak tersedia dan cadangan AI Studio belum dikonfigurasi.",
                ) from web_exc
            is_fallback = True

    if draft is None:
        try:
            draft = await asyncio.to_thread(grade_sheet_with_ai, ai_jpeg_bytes, rubric)
            engine_used = "ai_studio"
            if USE_GEMINI_WEB:
                is_fallback = True
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except Exception as exc:
            logger.exception("Kesalahan koreksi AI (exam_id=%s)", exam_id)
            if "429" in str(exc) or "RESOURCE_EXHAUSTED" in str(exc):
                raise HTTPException(
                    status_code=429,
                    detail="Kuota AI sementara penuh. Tunggu 1 menit lalu coba lagi.",
                ) from exc
            raise HTTPException(
                status_code=500,
                detail="Gagal mengoreksi lembar jawaban dengan AI. Coba foto ulang dengan pencahayaan jelas.",
            ) from exc

    rubric_lookup = {item.number: item for item in rubric}
    summary = summarize_ai_grades(draft.items, rubric_lookup)

    manual_name = student_identifier.strip()[:120]
    detected_name = draft.detected_student_name.strip()[:120]
    detected_number = draft.detected_student_number.strip()[:40]
    if header_identity_override is not None:
        hdr_name, hdr_num = header_identity_override
        if hdr_name:
            detected_name = hdr_name
        if hdr_num:
            detected_number = hdr_num
    if manual_name:
        resolved_student = manual_name
    elif detected_number and detected_name:
        resolved_student = f"{detected_number} - {detected_name}"[:120]
    else:
        resolved_student = detected_name or detected_number or "Tanpa Nama"

    preview_b64 = base64.b64encode(preview_jpeg_bytes).decode("utf-8")

    response_payload = {
        "exam_id": exam_id,
        "detected_student_name": detected_name,
        "detected_student_number": detected_number,
        "student_identifier": resolved_student,
        "score": summary["score"],
        "total_points": summary["total_points"],
        "max_total_points": summary["max_total_points"],
        "correct_count": summary["correct_count"],
        "wrong_count": summary["wrong_count"],
        "ambiguous_count": summary["ambiguous_count"],
        "items": summary["items"],
        "preview_image_base64": f"data:image/jpeg;base64,{preview_b64}",
        "engine_used": engine_used,
        "is_fallback": is_fallback,
    }
    response.headers["X-Scanner-Engine"] = engine_used
    response.headers["X-Scanner-Fallback"] = "true" if is_fallback else "false"
    draft_id = live_sync.publish_scan(
        teacher_code, exam_id, "ai_draft", response_payload
    )
    return {**response_payload, "draft_id": draft_id}


@app.post(
    "/results/{exam_id}/confirm",
    dependencies=[Depends(limit_requests("confirm_result", max_requests=40, window_seconds=60))],
)
def confirm_ai_result(
    exam_id: int,
    payload: ConfirmAiResultPayload,
    teacher_code: str = Depends(require_workspace),
):
    if payload.draft_id and live_sync.is_already_saved(payload.draft_id):
        raise HTTPException(
            status_code=409,
            detail="Nilai lembar ini sudah disimpan dari perangkat lain.",
        )

    with get_db() as db:
        exam = db.fetch_one(
            "SELECT * FROM exams WHERE id = ? AND teacher_code = ?",
            (exam_id, teacher_code),
        )
        if not exam:
            raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

        raw_rubric = json.loads(exam.get("rubric_json") or "[]")
        rubric_lookup = {
            item["number"]: RubricItem.model_validate(item) for item in raw_rubric
        }
        summary = summarize_ai_grades(payload.items, rubric_lookup or None)

        inserted = db.fetch_one(
            """
            INSERT INTO scan_results
            (exam_id, student_identifier, score, correct_count, wrong_count, ambiguous_count, answers_json, image_path, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            RETURNING id
            """,
            (
                exam_id,
                payload.student_identifier,
                summary["score"],
                summary["correct_count"],
                summary["wrong_count"],
                summary["ambiguous_count"],
                json.dumps(summary["items"], ensure_ascii=False),
                "",
                now_wib_str(),
            ),
        )
        db.commit()

    live_sync.mark_saved_and_clear(
        teacher_code, exam_id, payload.draft_id, payload.student_identifier
    )

    return {
        "result_id": inserted["id"] if inserted else None,
        "student_identifier": payload.student_identifier,
        "score": summary["score"],
        "total_points": summary["total_points"],
        "max_total_points": summary["max_total_points"],
        "correct_count": summary["correct_count"],
        "wrong_count": summary["wrong_count"],
        "ambiguous_count": summary["ambiguous_count"],
    }


@app.get(
    "/live/events/{exam_id}",
    dependencies=[Depends(limit_requests("live_events", max_requests=20, window_seconds=60))],
)
async def stream_live_scan_events(
    exam_id: int,
    request: Request,
    teacher_code: str = Depends(require_workspace),
):
    exam = await asyncio.to_thread(_fetch_owned_exam, exam_id, teacher_code)
    if not exam:
        raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

    if not live_sync.can_accept_subscriber(teacher_code, exam_id):
        raise HTTPException(
            status_code=429,
            detail="Terlalu banyak perangkat tersambung bersamaan pada sesi ujian ini.",
        )

    return StreamingResponse(
        live_sync.subscribe(teacher_code, exam_id, request),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@app.post(
    "/live/draft/{exam_id}/discard",
    dependencies=[Depends(limit_requests("discard_draft", max_requests=30, window_seconds=60))],
)
def discard_live_draft(
    exam_id: int,
    payload: DiscardDraftPayload | None = None,
    teacher_code: str = Depends(require_workspace),
):
    with get_db() as db:
        exam = db.fetch_one(
            "SELECT 1 FROM exams WHERE id = ? AND teacher_code = ?",
            (exam_id, teacher_code),
        )
    if not exam:
        raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

    cleared = live_sync.discard(
        teacher_code,
        exam_id,
        payload.draft_id if payload else None,
    )
    return {"cleared": cleared}


@app.get(
    "/results/{exam_id}",
    dependencies=[Depends(limit_requests("get_results", max_requests=60, window_seconds=60))],
)
def get_exam_results(
    exam_id: int,
    teacher_code: str = Depends(require_workspace),
):
    with get_db() as db:
        exam = db.fetch_one(
            "SELECT 1 FROM exams WHERE id = ? AND teacher_code = ?",
            (exam_id, teacher_code),
        )
        if not exam:
            raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

        return db.fetch_all(
            """
            SELECT id, student_identifier, score, correct_count, wrong_count, ambiguous_count, created_at
            FROM scan_results
            WHERE exam_id = ?
            ORDER BY id DESC
            """,
            (exam_id,),
        )


@app.delete(
    "/results/{exam_id}/{result_id}",
    dependencies=[Depends(limit_requests("delete_result", max_requests=30, window_seconds=60))],
)
def delete_exam_result(
    exam_id: int,
    result_id: int,
    teacher_code: str = Depends(require_workspace),
):
    with get_db() as db:
        exam = db.fetch_one(
            "SELECT 1 FROM exams WHERE id = ? AND teacher_code = ?",
            (exam_id, teacher_code),
        )
        if not exam:
            raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

        target = db.fetch_one(
            "SELECT id, image_path FROM scan_results WHERE id = ? AND exam_id = ?",
            (result_id, exam_id),
        )
        if not target:
            raise HTTPException(
                status_code=404, detail="Data hasil siswa tidak ditemukan."
            )

        db.execute(
            "DELETE FROM scan_results WHERE id = ? AND exam_id = ?",
            (result_id, exam_id),
        )
        db.commit()

    raw_image_path = (target.get("image_path") or "").strip()
    if raw_image_path:
        try:
            scans_root = SCANS_DIR.resolve()
            img_path = Path(raw_image_path).resolve()
            if img_path.is_relative_to(scans_root) and img_path.is_file():
                img_path.unlink(missing_ok=True)
        except OSError:
            pass

    return {"deleted": True, "result_id": result_id}
