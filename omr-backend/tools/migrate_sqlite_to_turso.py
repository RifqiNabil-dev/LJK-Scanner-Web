"""
Skrip migrasi satu kali dari SQLite lokal (/opt/omr-backend/data/omr.db) ke Turso Cloud.
Aman dijalankan berulang kali (menggunakan INSERT OR IGNORE).

Cara menjalankan di server Proxmox:
    cd /opt/omr-backend
    source venv/bin/activate
    export TURSO_DATABASE_URL="libsql://<nama-db>-<user>.turso.io"
    export TURSO_AUTH_TOKEN="<token-anda>"
    python -m tools.migrate_sqlite_to_turso
"""

import os
from pathlib import Path
import sqlite3
import sys

from app.database import DB_PATH, get_db, init_db, is_turso_enabled


def migrate(sqlite_path: Path) -> None:
    if not is_turso_enabled():
        print(
            "ERROR: TURSO_DATABASE_URL dan TURSO_AUTH_TOKEN harus diset terlebih dahulu.",
            file=sys.stderr,
        )
        sys.exit(1)

    if not sqlite_path.exists():
        print(f"ERROR: File SQLite lokal tidak ditemukan di {sqlite_path}", file=sys.stderr)
        sys.exit(1)

    print("1. Menyiapkan skema tabel di Turso...")
    init_db()

    local_conn = sqlite3.connect(sqlite_path)
    local_conn.row_factory = sqlite3.Row

    try:
        workspaces = local_conn.execute(
            "SELECT code, teacher_name, created_at FROM workspaces"
        ).fetchall()
        exam_cols = {
            row["name"]
            for row in local_conn.execute("PRAGMA table_info(exams)").fetchall()
        }
        has_exam_type = "exam_type" in exam_cols
        has_rubric_json = "rubric_json" in exam_cols
        exams = local_conn.execute(
            f"""
            SELECT id, teacher_code, title, class_name,
                   {"COALESCE(exam_type, 'omr')" if has_exam_type else "'omr'"} AS exam_type,
                   answer_key,
                   {"rubric_json" if has_rubric_json else "NULL"} AS rubric_json,
                   created_at
            FROM exams
            ORDER BY id ASC
            """
        ).fetchall()
        results = local_conn.execute(
            """
            SELECT id, exam_id, student_identifier, score, correct_count,
                   wrong_count, ambiguous_count, answers_json, image_path, created_at
            FROM scan_results
            ORDER BY id ASC
            """
        ).fetchall()
    finally:
        local_conn.close()

    with get_db() as remote:
        print(f"2. Menyalin {len(workspaces)} workspace...")
        for row in workspaces:
            remote.execute(
                """
                INSERT OR IGNORE INTO workspaces (code, teacher_name, created_at)
                VALUES (?, ?, ?)
                """,
                (row["code"], row["teacher_name"], row["created_at"]),
            )

        print(f"3. Menyalin {len(exams)} ujian...")
        for row in exams:
            remote.execute(
                """
                INSERT OR IGNORE INTO exams
                (id, teacher_code, title, class_name, exam_type, answer_key, rubric_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    row["id"],
                    row["teacher_code"],
                    row["title"],
                    row["class_name"],
                    row["exam_type"],
                    row["answer_key"],
                    row["rubric_json"],
                    row["created_at"],
                ),
            )

        print(f"4. Menyalin {len(results)} hasil scan...")
        for row in results:
            remote.execute(
                """
                INSERT OR IGNORE INTO scan_results
                (id, exam_id, student_identifier, score, correct_count,
                 wrong_count, ambiguous_count, answers_json, image_path, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    row["id"],
                    row["exam_id"],
                    row["student_identifier"],
                    row["score"],
                    row["correct_count"],
                    row["wrong_count"],
                    row["ambiguous_count"],
                    row["answers_json"],
                    row["image_path"],
                    row["created_at"],
                ),
            )

        remote.commit()

    print("Migrasi ke Turso selesai dengan sukses!")


if __name__ == "__main__":
    source = Path(os.getenv("LOCAL_SQLITE_PATH", str(DB_PATH)))
    migrate(source)
