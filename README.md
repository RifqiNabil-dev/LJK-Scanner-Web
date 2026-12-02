<div align="center">
  <img src="./public/favicon.svg" alt="Ruang Koreksi Logo" width="64" height="64" />
  <h1>Ruang Koreksi</h1>
  <p><strong>Fast, automated answer-sheet grading for teachers — from phone camera to class gradebook.</strong></p>

  <p>
    <strong>English</strong> · <a href="./README.id.md">Bahasa Indonesia</a>
  </p>

  <p>
    <a href="https://ruangkoreksi.my.id"><img src="https://img.shields.io/badge/Live-ruangkoreksi.my.id-24282D?style=flat-square" alt="Live Demo" /></a>
    <img src="https://img.shields.io/badge/React-19-24282D?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-6-24282D?style=flat-square&logo=typescript&logoColor=3178C6" alt="TypeScript" />
    <img src="https://img.shields.io/badge/FastAPI-Python-24282D?style=flat-square&logo=fastapi&logoColor=009688" alt="FastAPI" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-v4-24282D?style=flat-square&logo=tailwindcss&logoColor=38BDF8" alt="Tailwind CSS v4" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-GPL--3.0-FF6B45?style=flat-square" alt="GPL-3.0 License" /></a>
  </p>
</div>

---

## Overview

**Ruang Koreksi** is a lightweight web application built for a two-device classroom workflow: capture student answer sheets quickly using a **smartphone camera** in class, and create exams, review scores, and export gradebooks comfortably on a **laptop/desktop**.

It supports both classic **bubble-sheet OMR** (processed locally with OpenCV) and **mixed handwritten assessment sheets** (graded with Gemini Vision AI + deterministic server-side scoring for objective questions).

---

## Key Features

- **Dual Grading Engines**
  - **Bubble OMR Mode (Local OpenCV):** Perspective alignment via AKAZE feature matching & RANSAC homography, shadow-resistant adaptive thresholding, and visual overlay preview for A–E bubble sheets.
  - **Auto Assessment Mode (Gemini Vision AI):** Handles mixed handwritten sheets (*Pilihan Ganda*, *Pilihan Ganda Kompleks*, *Jawaban Singkat*, *Menjodohkan*, and *Uraian*).
    - **Answer-Key Extraction:** Snap a photo of the teacher's handwritten answer key to auto-populate the rubric and section weights.
    - **Blind Reading for Objective Questions:** Multiple-choice (`pg`) and complex multiple-choice (`pg_kompleks`) keys are hidden from the vision model and graded deterministically on the Python server to eliminate confirmation bias.
    - **Teacher Review & Per-Item Image Preview:** Adjust any item's score before saving, with a pop-out photo preview button on every question card.
    - **Resilient AI Pipeline:** Native `MEDIA_RESOLUTION_HIGH`, per-model 30s timeout, and automatic multi-model fallback.
- **Real-Time Live Sync (Phone ↔ Laptop)**
  - Powered by **Server-Sent Events (SSE)** per teacher workspace and exam session.
  - Snap a sheet on your phone and the graded draft + photo appear automatically on your laptop for wide-screen review.
  - Saving or discarding on one device automatically resets the other, with `draft_id` idempotency to prevent duplicate saves.
- **Zero-Friction Teacher Workspace**
  - Isolated teacher spaces via unique cryptographically generated codes (`X-Teacher-Code`), with optional invite-only registration PIN (`WORKSPACE_REGISTRATION_PIN`).
- **Class Gradebook & Safe CSV Export**
  - Instant summary statistics (count, class average, highest, lowest) and one-click CSV download with formula-injection sanitization.
- **Pensil 2B Design System (Light & Dark Mode)**
  - High-contrast graphite-neutral palette with crisp `Plus Jakarta Sans` UI typography and `JetBrains Mono` tabular numerals for scores and question numbers.
  - Sticky bottom thumb-zone camera button on mobile (iOS Safari ready).

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, shadcn/ui (Radix UI), Motion, Lucide Icons, Sonner |
| **Backend** | Python 3, FastAPI, Uvicorn, Pydantic v2 |
| **Computer Vision & AI** | OpenCV (`opencv-python-headless`), Pillow, `pillow-heif` (iPhone HEIC support), Google GenAI SDK (`google-genai`) |
| **Database** | SQLite (local WAL mode) or Turso Cloud (`libsql`) |
| **Deployment** | Vercel (Frontend) + Proxmox LXC / `systemd` + Cloudflare Tunnel (Backend) |

---

## Project Structure

```text
ljk-scanner-web/
├── index.html                  # App entry HTML & dark-mode bootstrap
├── vercel.json                 # Production HTTP security headers (CSP, HSTS, XFO)
├── public/
│   └── favicon.svg             # Ruang Koreksi OMR Grid icon
├── docs/
│   └── brand-preview.html      # Offline brand & palette reference
├── src/
│   ├── App.tsx                 # Main shell, tabs, workspace gate, footer
│   ├── index.css               # Pensil 2B light/dark design tokens
│   ├── components/
│   │   ├── TeacherWorkspaceGate.tsx
│   │   ├── layout/             # AppHeader, BrandLogo, ThemeToggle, WorkspaceBadge
│   │   ├── tabs/               # ScanTab, AiScanReview, CreateExamTab, ResultsTab
│   │   └── ui/                 # shadcn/ui primitives
│   ├── lib/                    # api.ts (REST + SSE), csv.ts, format.ts, image.ts, sections.ts, workspace.ts
│   └── types/omr.ts            # Shared TypeScript contracts
└── omr-backend/
    ├── requirements.txt        # Python dependencies
    ├── app/
    │   ├── main.py             # FastAPI routes, security middleware, OMR & AI orchestration
    │   ├── ai_grader.py        # Gemini Vision key extraction, blind reading, deterministic PG/PGK grading
    │   ├── live_sync.py        # Thread-safe in-memory SSE hub (Phone ↔ Laptop)
    │   ├── database.py         # Unified SQLite / Turso (libsql) wrapper & schema migration
    │   ├── rate_limit.py       # Bounded LRU sliding-window rate limiter & trusted proxy IP resolution
    │   ├── image_loader.py     # HEIC/JPG/PNG/WEBP loader with EXIF transpose & decompression-bomb guard
    │   ├── feature_align.py    # AKAZE + homography perspective alignment
    │   └── omr_reader.py       # Adaptive-threshold bubble detector & overlay renderer
    └── tools/
        ├── calibrate.py                # Interactive OMR bubble-grid coordinate calibrator
        └── migrate_sqlite_to_turso.py  # One-time SQLite → Turso migration utility
```

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and **npm**
- **Python** 3.10+
- A **Google Gemini API key** (for Auto Assessment AI mode; Bubble OMR works fully offline)

### 1. Frontend Setup

```bash
npm install
cp .env.example .env
```

Edit `.env` to point to your backend URL:

```env
VITE_API_BASE_URL=http://127.0.0.1:8000
```

Run the development server or build for production:

```bash
npm run dev      # Start Vite dev server
npm run build    # Type-check & production build to dist/
npm run lint     # Run ESLint
```

### 2. Backend Setup

```bash
cd omr-backend
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Start the FastAPI server:

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

---

## Environment Variables

### Frontend (`.env` / Vercel)

| Variable | Required | Description |
| :--- | :---: | :--- |
| `VITE_API_BASE_URL` | Yes | Public HTTPS URL of the FastAPI backend (no trailing slash) |

### Backend (`omr-backend/.env` / Proxmox `systemd`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `APP_ENV` | `production` | Disables `/docs`, `/redoc`, `/openapi.json` when set to `production` |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Comma-separated allowed CORS origins (include both root & `www.` domains) |
| `GEMINI_API_KEY` | *(empty)* | Google Gemini API key for Auto Assessment mode |
| `GEMINI_MODEL` | *(empty)* | Optional primary Gemini model override for both key extraction and grading |
| `GEMINI_KEY_MODELS` | `gemini-3.5-flash-lite,...` | Optional comma-separated fallback chain for `/ai/extract-key` |
| `GEMINI_SCAN_MODELS` | `gemini-3.5-flash-lite,gemini-3.1-flash-lite` | Optional comma-separated fallback chain for `/scan-ai/{exam_id}` |
| `GEMINI_TIMEOUT_MS` | `30000` | Per-model HTTP timeout in milliseconds |
| `WORKSPACE_REGISTRATION_PIN` | *(empty)* | Optional invite PIN required to create new teacher workspaces |
| `TRUSTED_PROXY_IPS` | `127.0.0.1,::1` | Trusted reverse proxy / Cloudflare Tunnel IPs allowed to supply `CF-Connecting-IP` |
| `AI_GLOBAL_DAILY_LIMIT` | `500` | Global daily AI request cap across all workspaces |
| `AI_WORKSPACE_HOURLY_LIMIT` | `100` | Hourly AI request cap per teacher workspace |
| `TURSO_DATABASE_URL` | *(empty)* | Turso `libsql://...` URL (falls back to local SQLite when unset) |
| `TURSO_AUTH_TOKEN` | *(empty)* | Turso authentication token |
| `OMR_BASE_DIR` | `/opt/omr-backend` | Base directory for templates, SQLite DB, and optional scan storage |
| `SAVE_SCAN_IMAGES` | `false` | Set `true` to archive OMR overlay JPEGs locally (auto-pruned after retention window) |
| `SCAN_IMAGE_RETENTION_DAYS` | `30` | Retention period in days when `SAVE_SCAN_IMAGES=true` |

---

## API Overview

All teacher-scoped endpoints require the `X-Teacher-Code` header.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/` | Minimal health check (`{"status": "online"}`) |
| `POST` | `/workspaces` | Create a new teacher workspace (supports optional invite PIN) |
| `GET` | `/workspaces/{code}` | Verify an existing teacher workspace code |
| `GET` | `/exams` | List exams owned by the active teacher workspace |
| `POST` | `/exams` | Create a Bubble OMR or Auto Assessment AI exam |
| `POST` | `/ai/extract-key` | Extract structured rubric & answer key from a handwritten key photo |
| `POST` | `/scan/{exam_id}` | Grade a Bubble OMR sheet via OpenCV and broadcast via Live Sync |
| `POST` | `/scan-ai/{exam_id}` | Grade a handwritten sheet via Gemini Vision + deterministic PG/PGK engine |
| `POST` | `/results/{exam_id}/confirm` | Save reviewed AI grades to gradebook (with duplicate-save guard) |
| `GET` | `/results/{exam_id}` | Fetch class gradebook results for an exam |
| `GET` | `/live/events/{exam_id}` | Real-time SSE stream for Phone ↔ Laptop Live Sync |
| `POST` | `/live/draft/{exam_id}/discard` | Discard active live draft across connected devices |

---

## Deployment

### Frontend (Vercel)
1. Import this repository into Vercel as a single **Vite** project (Root Directory `./`, Build Command `npm run build`, Output Directory `dist`).
2. Add `VITE_API_BASE_URL` pointing to your public HTTPS backend URL.
3. Security headers (`vercel.json`) are applied automatically.

### Backend (Proxmox LXC + Cloudflare Tunnel)
1. Deploy `omr-backend/` to `/opt/omr-backend` inside a Python virtual environment and run Uvicorn via `systemd` (`ljk-api.service`).
2. Configure `ALLOWED_ORIGINS`, `WORKSPACE_REGISTRATION_PIN`, `TRUSTED_PROXY_IPS` (include your Cloudflare Tunnel LXC IP), and `GEMINI_API_KEY` in `/opt/omr-backend/.env`.
3. Expose port `8000` over HTTPS via Cloudflare Tunnel.

---

## Security Highlights

- **Strict Tenant Isolation:** Every exam, scan, result, and SSE stream verifies `teacher_code` ownership in parameterized SQL queries.
- **Anti-Abuse Controls:** Bounded LRU sliding-window rate limiter with trusted-proxy IP verification, SSE subscriber caps (5 per exam / 100 global), optional invite PIN (`secrets.compare_digest`), and daily/hourly AI budget guards.
- **Safe File & Prompt Handling:** 15 MB streaming upload cap, Pillow magic-byte validation, 50 MP decompression-bomb limit, UUID filenames with path-containment checks, `system_instruction` separation against visual prompt injection, and CSV formula-injection neutralization.
- **Hardened HTTP Headers:** CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on sensitive API responses.

---

## License & Author

Licensed under the [GNU General Public License v3.0](./LICENSE).

Created by [**RifqiNabil-dev**](https://github.com/RifqiNabil-dev).
