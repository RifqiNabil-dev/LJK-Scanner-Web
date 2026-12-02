<div align="center">
  <img src="./public/favicon.svg" alt="Logo Ruang Koreksi" width="64" height="64" />
  <h1>Ruang Koreksi</h1>
  <p><strong>Koreksi lembar jawaban otomatis untuk guru — dari kamera HP langsung ke rekap nilai kelas.</strong></p>

  <p>
    <a href="./README.md">English</a> · <strong>Bahasa Indonesia</strong>
  </p>

  <p>
    <a href="https://ruangkoreksi.my.id"><img src="https://img.shields.io/badge/Live-ruangkoreksi.my.id-24282D?style=flat-square" alt="Live Demo" /></a>
    <img src="https://img.shields.io/badge/React-19-24282D?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
    <img src="https://img.shields.io/badge/TypeScript-6-24282D?style=flat-square&logo=typescript&logoColor=3178C6" alt="TypeScript" />
    <img src="https://img.shields.io/badge/FastAPI-Python-24282D?style=flat-square&logo=fastapi&logoColor=009688" alt="FastAPI" />
    <img src="https://img.shields.io/badge/Tailwind_CSS-v4-24282D?style=flat-square&logo=tailwindcss&logoColor=38BDF8" alt="Tailwind CSS v4" />
    <a href="./LICENSE"><img src="https://img.shields.io/badge/Lisensi-GPL--3.0-FF6B45?style=flat-square" alt="Lisensi GPL-3.0" /></a>
  </p>
</div>

---

## Ringkasan

**Ruang Koreksi** adalah aplikasi web ringan yang dirancang khusus untuk alur kerja dua perangkat guru: memotret lembar jawaban siswa secara cepat memakai **kamera HP** di kelas, lalu membuat ujian, meninjau nilai, serta mengekspor rekap kelas dengan nyaman di **laptop/desktop**.

Aplikasi ini mendukung dua metode sekaligus: **LJK Bulatan (OMR lokal berbasis OpenCV)** dan **Lembar Auto Asesmen tulisan tangan** (berbasis Gemini Vision AI dengan penilaian deterministik di server untuk soal pilihan ganda).

---

## Fitur Utama

- **Dua Mode Koreksi**
  - **Mode LJK Bulatan (OMR Lokal / OpenCV):** Pelurusan perspektif otomatis menggunakan deteksi fitur AKAZE & homografi RANSAC, *adaptive thresholding* tahan bayangan lampu kelas, serta pratinjau visual hasil deteksi untuk opsi A–E.
  - **Mode Auto Asesmen (Gemini Vision AI):** Mendukung lembar asesmen campuran tulisan tangan (**Pilihan Ganda**, **Pilihan Ganda Kompleks**, **Jawaban Singkat**, **Menjodohkan**, dan **Uraian**).
    - **Ekstrak Kunci Otomatis:** Foto lembar kunci tulisan tangan guru untuk mengisi rubrik dan bobot poin per bagian secara instan.
    - **Blind Reading untuk PG & PG Kompleks:** Kunci jawaban `pg` dan `pg_kompleks` disembunyikan dari model vision dan dinilai 100% secara deterministik di server Python agar bebas dari bias konfirmasi.
    - **Tinjau Nilai & Pop-out Gambar per Soal:** Guru dapat menyesuaikan poin tiap nomor sebelum disimpan, lengkap dengan tombol **Lihat gambar** langsung di setiap kartu nomor.
    - **Pipeline AI Andal:** Memakai `MEDIA_RESOLUTION_HIGH` bawaan Gemini, batas *timeout* 30 detik per model, dan auto-fallback multi-model.
- **Live Sync Real-Time (HP ↔ Laptop)**
  - Menggunakan **Server-Sent Events (SSE)** per kode ruang kerja dan sesi ujian.
  - Foto lembar siswa dari HP dan draf hasil koreksi + fotonya langsung muncul otomatis di layar laptop untuk ditinjau.
  - Begitu Anda menekan **Simpan Nilai ke Rekap** atau **Batal / Foto Ulang** di laptop, layar review di HP otomatis ikut reset, lengkap dengan proteksi simpan ganda (`draft_id`).
- **Akses Ruang Kerja Guru Tanpa Login Rumit**
  - Pemisahan data antar guru berbasis kode unik kriptografis (`X-Teacher-Code`), didukung fitur opsional **Kode Undangan** (`WORKSPACE_REGISTRATION_PIN`) agar hanya rekan/lingkaran yang dikenal yang dapat mendaftar.
- **Rekap Nilai Kelas & Ekspor CSV Aman**
  - Ringkasan otomatis (jumlah peserta, rata-rata kelas, skor tertinggi, terendah) dan unduh CSV satu klik yang aman dari *CSV Formula Injection*.
- **Sistem Desain Pensil 2B (Mode Terang & Gelap)**
  - Palet grafit netral berkontras tinggi dengan tipografi `Plus Jakarta Sans` dan angka tabular `JetBrains Mono`.
  - Tombol kamera menempel di area ibu jari bawah layar (*sticky bottom thumb-zone*) pada perangkat seluler (optimal untuk Safari iOS).

---

## Teknologi yang Digunakan

| Lapisan | Teknologi |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 8, Tailwind CSS v4, shadcn/ui (Radix UI), Motion, Lucide Icons, Sonner |
| **Backend** | Python 3, FastAPI, Uvicorn, Pydantic v2 |
| **Computer Vision & AI** | OpenCV (`opencv-python-headless`), Pillow, `pillow-heif` (dukungan foto HEIC iPhone), Google GenAI SDK (`google-genai`) |
| **Database** | SQLite (mode WAL lokal) atau Turso Cloud (`libsql`) |
| **Deployment** | Vercel (Frontend) + Proxmox LXC / `systemd` + Cloudflare Tunnel (Backend) |

---

## Struktur Proyek

```text
ljk-scanner-web/
├── index.html                  # HTML utama & inisialisasi mode gelap
├── vercel.json                 # HTTP Security Headers produksi (CSP, HSTS, XFO)
├── public/
│   └── favicon.svg             # Ikon Kisi OMR Ruang Koreksi
├── docs/
│   └── brand-preview.html      # Referensi palet warna & logo (non-publik)
├── src/
│   ├── App.tsx                 # Kerangka utama, tab, ruang kerja, & footer
│   ├── index.css               # Token warna Pensil 2B (terang & gelap)
│   ├── components/
│   │   ├── TeacherWorkspaceGate.tsx
│   │   ├── layout/             # AppHeader, BrandLogo, ThemeToggle, WorkspaceBadge
│   │   ├── tabs/               # ScanTab, AiScanReview, CreateExamTab, ResultsTab
│   │   └── ui/                 # Komponen dasar shadcn/ui
│   ├── lib/                    # api.ts (REST + SSE), csv.ts, format.ts, image.ts, sections.ts, workspace.ts
│   └── types/omr.ts            # Definisi tipe TypeScript
└── omr-backend/
    ├── requirements.txt        # Daftar dependensi Python
    ├── app/
    │   ├── main.py             # Endpoint FastAPI, middleware keamanan, orkestrasi OMR & AI
    │   ├── ai_grader.py        # Ekstraksi kunci, blind reading, & penilaian deterministik PG/PGK
    │   ├── live_sync.py        # Hub SSE in-memory thread-safe (HP ↔ Laptop)
    │   ├── database.py         # Wrapper seragam SQLite / Turso (libsql) & migrasi skema
    │   ├── rate_limit.py       # Rate limiter LRU sliding-window & validasi IP proxy tepercaya
    │   ├── image_loader.py     # Loader HEIC/JPG/PNG/WEBP + EXIF transpose & anti decompression bomb
    │   ├── feature_align.py    # Penjajaran perspektif AKAZE + homografi
    │   └── omr_reader.py       # Detektor bulatan adaptive thresholding & overlay hasil
    └── tools/
        ├── calibrate.py                # Alat kalibrasi koordinat bulatan LJK interaktif
        └── migrate_sqlite_to_turso.py  # Skrip migrasi satu kali SQLite → Turso Cloud
```

---

## Menjalankan Secara Lokal

### Prasyarat

- **Node.js** 20+ dan **npm**
- **Python** 3.10+
- **Google Gemini API Key** (untuk mode Auto Asesmen AI; mode LJK OMR dapat berjalan penuh secara lokal)

### 1. Menjalankan Frontend

```bash
npm install
cp .env.example .env
```

Sesuaikan alamat backend di `.env`:

```env
VITE_API_BASE_URL=http://127.0.0.1:8000
```

Jalankan server pengembangan atau build produksi:

```bash
npm run dev      # Server pengembangan Vite
npm run build    # Pengecekan tipe & build produksi ke dist/
npm run lint     # Pengecekan ESLint
```

### 2. Menjalankan Backend

```bash
cd omr-backend
python -m venv venv
source venv/bin/activate        # Windows: venv\Scripts\activate
pip install -r requirements.txt
```

Jalankan server FastAPI:

```bash
uvicorn app.main:app --host 0.0.0.0 --port 8000
```

---

## Variabel Lingkungan (`.env`)

### Frontend (`.env` / Vercel)

| Variabel | Wajib | Keterangan |
| :--- | :---: | :--- |
| `VITE_API_BASE_URL` | Ya | Alamat publik HTTPS backend FastAPI (tanpa `/` di akhir) |

### Backend (`omr-backend/.env` / Proxmox `systemd`)

| Variabel | Default | Keterangan |
| :--- | :--- | :--- |
| `APP_ENV` | `production` | Menonaktifkan `/docs`, `/redoc`, `/openapi.json` saat bernilai `production` |
| `ALLOWED_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Daftar origin CORS yang diizinkan (pisahkan dengan koma, sertakan domain utama & `www.`) |
| `GEMINI_API_KEY` | *(kosong)* | Kunci API Google Gemini untuk mode Auto Asesmen |
| `GEMINI_MODEL` | *(kosong)* | Opsional: model utama Gemini untuk ekstraksi kunci maupun koreksi lembar |
| `GEMINI_KEY_MODELS` | `gemini-3.5-flash-lite,...` | Opsional: urutan fallback model khusus `/ai/extract-key` |
| `GEMINI_SCAN_MODELS` | `gemini-3.5-flash-lite,gemini-3.1-flash-lite` | Opsional: urutan fallback model khusus `/scan-ai/{exam_id}` |
| `GEMINI_TIMEOUT_MS` | `30000` | Batas waktu HTTP per model dalam milidetik |
| `WORKSPACE_REGISTRATION_PIN` | *(kosong)* | Opsional: kode undangan wajib saat membuat kode guru baru |
| `TRUSTED_PROXY_IPS` | `127.0.0.1,::1` | Daftar IP proxy / LXC Cloudflare Tunnel tepercaya untuk membaca `CF-Connecting-IP` |
| `AI_GLOBAL_DAILY_LIMIT` | `500` | Batas kuota pemindaian AI harian global di server |
| `AI_WORKSPACE_HOURLY_LIMIT` | `100` | Batas pemindaian AI per jam untuk setiap ruang kerja guru |
| `TURSO_DATABASE_URL` | *(kosong)* | URL database Turso `libsql://...` (otomatis memakai SQLite lokal jika kosong) |
| `TURSO_AUTH_TOKEN` | *(kosong)* | Token autentikasi Turso Cloud |
| `OMR_BASE_DIR` | `/opt/omr-backend` | Direktori dasar template, database SQLite, dan penyimpanan scan |
| `SAVE_SCAN_IMAGES` | `false` | Set `true` untuk mengarsipkan JPEG hasil OMR di disk (otomatis dibersihkan sesuai retensi) |
| `SCAN_IMAGE_RETENTION_DAYS` | `30` | Lama penyimpanan file arsip (hari) jika `SAVE_SCAN_IMAGES=true` |

---

## Ringkasan Endpoint API

Seluruh endpoint ruang kerja mewajibkan header `X-Teacher-Code`.

| Metode | Endpoint | Fungsi |
| :--- | :--- | :--- |
| `GET` | `/` | Cek status hidup minimal (`{"status": "online"}`) |
| `POST` | `/workspaces` | Membuat kode ruang kerja guru baru (mendukung kode undangan opsional) |
| `GET` | `/workspaces/{code}` | Memverifikasi kode ruang kerja guru yang sudah ada |
| `GET` | `/exams` | Mengambil daftar sesi ujian milik kode guru aktif |
| `POST` | `/exams` | Membuat sesi ujian baru (OMR Bulatan atau Auto Asesmen AI) |
| `POST` | `/ai/extract-key` | Mengekstrak rubrik & kunci jawaban dari foto kunci tulisan tangan |
| `POST` | `/scan/{exam_id}` | Mengoreksi foto LJK OMR via OpenCV & menyiarkan ke Live Sync |
| `POST` | `/scan-ai/{exam_id}` | Mengoreksi lembar asesmen via Gemini Vision + mesin deterministik PG/PGK |
| `POST` | `/results/{exam_id}/confirm` | Menyimpan hasil tinjauan nilai AI ke rekap (anti simpan ganda) |
| `GET` | `/results/{exam_id}` | Mengambil rekap nilai seluruh siswa pada suatu ujian |
| `GET` | `/live/events/{exam_id}` | Stream SSE real-time untuk sinkronisasi HP ↔ Laptop |
| `POST` | `/live/draft/{exam_id}/discard` | Membatalkan draf aktif di seluruh perangkat yang terhubung |

---

## Panduan Deploy

### Frontend (Vercel)
1. Import repositori ini di Vercel sebagai satu proyek **Vite** (Root Directory `./`, Build Command `npm run build`, Output Directory `dist`).
2. Tambahkan Environment Variable `VITE_API_BASE_URL` yang mengarah ke URL publik HTTPS backend Anda.
3. Header keamanan di [vercel.json](./vercel.json) akan langsung diterapkan otomatis.

### Backend (Proxmox LXC + Cloudflare Tunnel)
1. Letakkan `omr-backend/` di `/opt/omr-backend` dengan Python `venv` dan jalankan Uvicorn melalui `systemd` (`ljk-api.service`).
2. Atur `ALLOWED_ORIGINS`, `WORKSPACE_REGISTRATION_PIN`, `TRUSTED_PROXY_IPS` (masukkan IP LXC Cloudflare Tunnel Anda), dan `GEMINI_API_KEY` di `/opt/omr-backend/.env`.
3. Publikasikan port `8000` lewat HTTPS menggunakan Cloudflare Tunnel.

---

## Ringkasan Keamanan

- **Isolasi Ruang Kerja Ketat:** Seluruh endpoint ujian, scan, rekap, dan SSE memverifikasi kepemilikan `teacher_code` dengan kueri SQL berparameter (`?`).
- **Perlindungan Penyalahgunaan:** Rate limiter *sliding-window* berbasis LRU dengan validasi IP proxy tepercaya, batas koneksi SSE (5 per ujian / 100 global), PIN undangan (`secrets.compare_digest`), serta batas kuota AI harian/per jam.
- **Keamanan File & Prompt:** Batas unggah 15 MB *streaming*, validasi format aktual via Pillow, batas 50 MP anti *decompression bomb*, penamaan file UUID anti *Path Traversal*, pemisahan `system_instruction` terhadap *visual prompt injection*, dan sanitasi *CSV Formula Injection*.
- **Header HTTP Terproteksi:** CSP, HSTS, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, dan `Cache-Control: no-store` pada respons API sensitif.

---

## Lisensi & Pembuat

Dirilis di bawah lisensi [GNU General Public License v3.0](./LICENSE).

Dibuat oleh [**RifqiNabil-dev**](https://github.com/RifqiNabil-dev).
