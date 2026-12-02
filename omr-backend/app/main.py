import base64
from contextlib import asynccontextmanager
from datetime import datetime
import json
import logging
import os
import secrets
from typing import Dict
import uuid

import cv2
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, field_validator

from app.database import BASE_DIR, get_db, init_db, is_turso_enabled
from app.feature_align import align_to_template
from app.image_loader import load_image_from_bytes
from app.omr_reader import grade_aligned_ljk
from app.rate_limit import limit_requests

logger = logging.getLogger("omr-backend")

TEMPLATE_IMG_PATH = BASE_DIR / "templates" / "master_template.jpg"
CONFIG_PATH = BASE_DIR / "templates" / "ljk_config.json"
SCANS_DIR = BASE_DIR / "storage" / "scans"

IS_PROD = os.getenv("APP_ENV", "production").strip().lower() == "production"
SAVE_SCAN_IMAGES = os.getenv("SAVE_SCAN_IMAGES", "true").strip().lower() in {
    "1",
    "true",
    "yes",
}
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


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    if SAVE_SCAN_IMAGES:
        SCANS_DIR.mkdir(parents=True, exist_ok=True)
    logger.info(
        "LJK OMR Engine dimulai (database=%s, save_scan_images=%s)",
        "turso" if is_turso_enabled() else "sqlite",
        SAVE_SCAN_IMAGES,
    )
    yield


app = FastAPI(
    title="LJK OMR Engine",
    version="1.2.0",
    lifespan=lifespan,
    docs_url=None if IS_PROD else "/docs",
    redoc_url=None if IS_PROD else "/redoc",
    openapi_url=None if IS_PROD else "/openapi.json",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "X-Teacher-Code"],
)


class ExamCreate(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    class_name: str = Field(..., min_length=1, max_length=60)
    answer_key: Dict[str, str] = Field(..., min_length=1)

    @field_validator("title", "class_name")
    @classmethod
    def validate_non_empty_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Kolom tidak boleh kosong.")
        return cleaned

    @field_validator("answer_key")
    @classmethod
    def validate_answer_key(cls, value: Dict[str, str]) -> Dict[str, str]:
        if len(value) > MAX_QUESTIONS:
            raise ValueError(f"Maksimal {MAX_QUESTIONS} soal per ujian.")
        cleaned: Dict[str, str] = {}
        for q_num, opt in value.items():
            if not q_num.isdigit() or not (1 <= int(q_num) <= MAX_QUESTIONS):
                raise ValueError(f"Nomor soal tidak valid: {q_num}")
            upper_opt = opt.strip().upper()
            if upper_opt not in VALID_OPTIONS:
                raise ValueError(f"Opsi jawaban tidak valid pada soal {q_num}.")
            cleaned[q_num] = upper_opt
        return cleaned


class WorkspaceCreate(BaseModel):
    teacher_name: str = Field(..., min_length=1, max_length=80)

    @field_validator("teacher_name")
    @classmethod
    def validate_teacher_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Nama guru wajib diisi.")
        return cleaned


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


@app.get("/")
def health_check():
    return {
        "status": "online",
        "ready": TEMPLATE_IMG_PATH.exists() and CONFIG_PATH.exists(),
    }


@app.post(
    "/workspaces",
    dependencies=[Depends(limit_requests("create_workspace", max_requests=5, window_seconds=60))],
)
def create_workspace(payload: WorkspaceCreate):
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
            "INSERT INTO workspaces (code, teacher_name) VALUES (?, ?)",
            (code, payload.teacher_name),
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
    "/exams",
    dependencies=[Depends(limit_requests("create_exam", max_requests=20, window_seconds=60))],
)
def create_exam(
    exam: ExamCreate,
    teacher_code: str = Depends(require_workspace),
):
    with get_db() as db:
        inserted = db.fetch_one(
            """
            INSERT INTO exams (teacher_code, title, class_name, answer_key)
            VALUES (?, ?, ?, ?)
            RETURNING id
            """,
            (teacher_code, exam.title, exam.class_name, json.dumps(exam.answer_key)),
        )
        db.commit()

    exam_id = inserted["id"] if inserted else None
    return {
        "id": exam_id,
        "title": exam.title,
        "class_name": exam.class_name,
        "message": "Ujian berhasil dibuat",
    }


@app.get("/exams")
def list_exams(teacher_code: str = Depends(require_workspace)):
    with get_db() as db:
        return db.fetch_all(
            "SELECT id, title, class_name, created_at FROM exams WHERE teacher_code = ? ORDER BY id DESC",
            (teacher_code,),
        )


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

    with get_db() as db:
        exam = db.fetch_one(
            "SELECT * FROM exams WHERE id = ? AND teacher_code = ?",
            (exam_id, teacher_code),
        )

    if not exam:
        raise HTTPException(status_code=404, detail="Ujian tidak ditemukan.")

    file_bytes = await read_limited_upload(file)

    try:
        answer_key = json.loads(exam["answer_key"])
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
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Kesalahan pemrosesan gambar LJK (exam_id=%s)", exam_id)
        raise HTTPException(
            status_code=500,
            detail="Terjadi kesalahan internal saat memproses gambar LJK.",
        ) from exc

    saved_path_str = ""
    if SAVE_SCAN_IMAGES:
        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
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
            (exam_id, student_identifier, score, correct_count, wrong_count, ambiguous_count, answers_json, image_path)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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


@app.get("/results/{exam_id}")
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
