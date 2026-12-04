#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Setup Browser Persisten (Playwright + Google Chrome + Xvfb + x11vnc)
# Target: Proxmox LXC (Debian/Ubuntu) RAM 2GB untuk Ruang Koreksi FastAPI Backend
# ==============================================================================

GEMINI_PROFILE_DIR="${GEMINI_PROFILE_DIR:-/opt/gemini-profile}"
VENV_DIR="${VENV_DIR:-/opt/omr-backend/venv}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Harap jalankan script ini sebagai root (atau dengan sudo)."
  exit 1
fi

echo "[1/5] Memperbarui indeks paket dan memasang xvfb, x11vnc, serta utilitas dasar..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  gnupg \
  wget \
  xvfb \
  xauth \
  x11vnc \
  fonts-liberation \
  xdg-utils

echo "[2/5] Memasang google-chrome-stable..."
if ! command -v google-chrome-stable >/dev/null 2>&1; then
  TMP_DEB="$(mktemp /tmp/google-chrome-stable.XXXXXX.deb)"
  trap 'rm -f "${TMP_DEB}"' EXIT
  wget -qO "${TMP_DEB}" "https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb"
  apt-get install -y "${TMP_DEB}"
  rm -f "${TMP_DEB}"
else
  echo "google-chrome-stable sudah terpasang: $(google-chrome-stable --version)"
fi

echo "[3/5] Memasang dependensi sistem Playwright Chromium..."
if [[ -x "${VENV_DIR}/bin/playwright" ]]; then
  "${VENV_DIR}/bin/playwright" install-deps chromium
elif command -v playwright >/dev/null 2>&1; then
  playwright install-deps chromium
else
  echo "PERINGATAN: CLI 'playwright' belum ditemukan."
  echo "Pastikan Anda sudah menginstal requirements.txt di virtualenv, lalu jalankan:"
  echo "  ${VENV_DIR}/bin/playwright install-deps chromium"
fi

echo "[4/5] Menyiapkan direktori profil persisten: ${GEMINI_PROFILE_DIR}"
mkdir -p "${GEMINI_PROFILE_DIR}"
chmod 700 "${GEMINI_PROFILE_DIR}"

echo "[5/5] Selesai!"
cat <<'EOF'

================================================================================
LANGKAH 1 — LOGIN PERTAMA KALI KE AKUN GEMINI PLUS VIA VNC SEMENTARA
================================================================================
Jalankan perintah berikut di LXC untuk login manual sekali saja agar sesi Google
tersimpan permanen di /opt/gemini-profile (jalankan dari laptop Anda via SSH
port-forwarding agar VNC tetap aman di localhost):

  1) Dari laptop (MacBook/PC), buka tunnel SSH ke LXC:
       ssh -L 5900:127.0.0.1:5900 root@<IP-LXC>

  2) Di terminal LXC, jalankan Xvfb, x11vnc (bind ke localhost), dan Chrome:
       Xvfb :99 -screen 0 1280x800x24 &
       XVFB_PID=$!
       x11vnc -display :99 -localhost -nopw -forever -shared &
       VNC_PID=$!
       DISPLAY=:99 google-chrome-stable \
         --user-data-dir=/opt/gemini-profile \
         --no-sandbox \
         --disable-dev-shm-usage \
         --disable-gpu \
         --disable-blink-features=AutomationControlled \
         --window-size=1280,800 \
         "https://gemini.google.com/app"

  3) Buka VNC Viewer di laptop -> hubungkan ke: 127.0.0.1:5900
     Login ke akun Google Gemini Plus Anda sampai halaman chat Gemini App terbuka.

  4) Setelah login berhasil, tutup jendela Chrome dengan rapi (atau tekan Ctrl+C),
     lalu hentikan VNC & Xvfb sementara:
       kill "${VNC_PID}" "${XVFB_PID}" 2>/dev/null || true

================================================================================
LANGKAH 2 — MENJALANKAN FASTAPI / UVICORN DENGAN xvfb-run
================================================================================
Pastikan .env backend memiliki:
  USE_GEMINI_WEB=true
  GEMINI_PROFILE_DIR=/opt/gemini-profile
  GEMINI_MAX_SCANS_PER_SESSION=12
  TELEGRAM_BOT_TOKEN=<token-bot-anda>
  TELEGRAM_CHAT_ID=<chat-id-admin>
  GEMINI_API_KEY=<api-key-ai-studio-untuk-fallback>

Contoh menjalankan secara manual:
  cd /opt/omr-backend
  xvfb-run -a --server-args="-screen 0 1280x800x24" \
    /opt/omr-backend/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000

Contoh baris ExecStart pada systemd (/etc/systemd/system/omr-backend.service):
  ExecStart=/usr/bin/xvfb-run -a --server-args="-screen 0 1280x800x24" \
    /opt/omr-backend/venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000

Catatan penting:
  - Jalankan dengan 1 worker saja (default Uvicorn) karena browser persisten
    menggunakan 1 profil (/opt/gemini-profile) dan 1 tab dengan asyncio.Lock().
================================================================================
EOF
