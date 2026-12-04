from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import os
import sqlite3
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Sequence

BASE_DIR = Path(os.getenv("OMR_BASE_DIR", "/opt/omr-backend"))
DB_PATH = BASE_DIR / "data" / "omr.db"
WIB = timezone(timedelta(hours=7))


def now_wib_str() -> str:
    """Kembalikan waktu saat ini dalam WIB (UTC+7) format SQLite YYYY-MM-DD HH:MM:SS."""
    return datetime.now(WIB).strftime("%Y-%m-%d %H:%M:%S")


def get_turso_config() -> tuple[str, str]:
    url = os.getenv("TURSO_DATABASE_URL", "").strip()
    token = os.getenv("TURSO_AUTH_TOKEN", "").strip()
    return url, token


def is_turso_enabled() -> bool:
    url, token = get_turso_config()
    return bool(url and token)


class Database:
    """Wrapper seragam untuk sqlite3 lokal dan Turso (libsql) agar hasil query selalu berupa dict."""

    def __init__(self, raw_conn: Any) -> None:
        self._conn = raw_conn

    def execute(self, sql: str, params: Sequence[Any] = ()) -> Any:
        return self._conn.execute(sql, tuple(params))

    def fetch_one(self, sql: str, params: Sequence[Any] = ()) -> Optional[Dict[str, Any]]:
        cursor = self.execute(sql, params)
        row = cursor.fetchone()
        if row is None:
            return None
        columns = [col[0] for col in (cursor.description or ())]
        return dict(zip(columns, row))

    def fetch_all(self, sql: str, params: Sequence[Any] = ()) -> List[Dict[str, Any]]:
        cursor = self.execute(sql, params)
        rows = cursor.fetchall()
        if not rows:
            return []
        columns = [col[0] for col in (cursor.description or ())]
        return [dict(zip(columns, row)) for row in rows]

    def commit(self) -> None:
        self._conn.commit()


def _open_raw_connection() -> Any:
    url, token = get_turso_config()
    if url and token:
        try:
            import libsql  # type: ignore[import-not-found]
        except ImportError as exc:
            raise RuntimeError(
                "TURSO_DATABASE_URL aktif, tetapi paket 'libsql' belum terpasang. "
                "Jalankan: pip install libsql"
            ) from exc

        conn = libsql.connect(database=url, auth_token=token)
        try:
            conn.execute("PRAGMA foreign_keys = ON")
        except Exception:
            pass
        return conn

    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=5.0)
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


@contextmanager
def get_db() -> Iterator[Database]:
    raw_conn = _open_raw_connection()
    try:
        yield Database(raw_conn)
    finally:
        raw_conn.close()


def init_db() -> None:
    with get_db() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS workspaces (
                code TEXT PRIMARY KEY,
                teacher_name TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT (datetime('now', '+7 hours'))
            )
        """)

        db.execute("""
            CREATE TABLE IF NOT EXISTS exams (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                teacher_code TEXT NOT NULL DEFAULT 'DEFAULT',
                title TEXT NOT NULL,
                class_name TEXT NOT NULL,
                exam_type TEXT NOT NULL DEFAULT 'omr',
                answer_key TEXT NOT NULL,
                rubric_json TEXT,
                created_at TIMESTAMP DEFAULT (datetime('now', '+7 hours'))
            )
        """)

        # Migrasi kolom aman untuk database lama (Turso / SQLite)
        existing_cols = {
            row["name"] for row in db.fetch_all("PRAGMA table_info(exams)")
        }
        if "exam_type" not in existing_cols:
            db.execute(
                "ALTER TABLE exams ADD COLUMN exam_type TEXT NOT NULL DEFAULT 'omr'"
            )
        if "rubric_json" not in existing_cols:
            db.execute("ALTER TABLE exams ADD COLUMN rubric_json TEXT")

        db.execute("""
            CREATE TABLE IF NOT EXISTS scan_results (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                exam_id INTEGER NOT NULL,
                student_identifier TEXT,
                score REAL NOT NULL,
                correct_count INTEGER NOT NULL,
                wrong_count INTEGER NOT NULL,
                ambiguous_count INTEGER NOT NULL,
                answers_json TEXT NOT NULL,
                image_path TEXT NOT NULL,
                created_at TIMESTAMP DEFAULT (datetime('now', '+7 hours')),
                FOREIGN KEY (exam_id) REFERENCES exams (id)
            )
        """)

        db.execute(
            "CREATE INDEX IF NOT EXISTS idx_exams_teacher_code ON exams (teacher_code)"
        )
        db.execute(
            "CREATE INDEX IF NOT EXISTS idx_scan_results_exam_id ON scan_results (exam_id)"
        )

        db.commit()
