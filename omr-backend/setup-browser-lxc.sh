#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Setup Browser Persisten (Playwright + Google Chrome + Xvfb + x11vnc)
# Target: Proxmox LXC (Debian/Ubuntu) RAM 2GB untuk Ruang Koreksi FastAPI Backend
# Hardening: User non-root (omruser), APT GPG Chrome resmi, dan VNC ber-password
# ==============================================================================

GEMINI_PROFILE_DIR="${GEMINI_PROFILE_DIR:-/opt/gemini-profile}"
APP_DIR="${APP_DIR:-/opt/omr-backend}"
VENV_DIR="${VENV_DIR:-${APP_DIR}/venv}"
APP_USER="${APP_USER:-omruser}"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Harap jalankan script ini sebagai root (atau dengan sudo)."
  exit 1
fi

echo "[1/6] Memperbarui indeks paket dan memasang xvfb, xauth, x11vnc, serta utilitas dasar..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  gnupg \
  openssl \
  xvfb \
  xauth \
  x11vnc \
  fonts-liberation \
  xdg-utils

echo "[2/6] Mendaftarkan repositori APT resmi Google Chrome (terverifikasi GPG) dan memasang Chrome..."
KEYRING_PATH="/usr/share/keyrings/google-chrome.gpg"
REPO_FILE="/etc/apt/sources.list.d/google-chrome.list"
if [[ ! -f "${KEYRING_PATH}" ]]; then
  curl -fsSL "https://dl.google.com/linux/linux_signing_key.pub" | gpg --dearmor -o "${KEYRING_PATH}"
  chmod 644 "${KEYRING_PATH}"
fi
if [[ ! -f "${REPO_FILE}" ]]; then
  echo "deb [arch=amd64 signed-by=${KEYRING_PATH}] https://dl.google.com/linux/chrome/deb/ stable main" > "${REPO_FILE}"
fi
apt-get update -y
apt-get install -y google-chrome-stable

echo "[3/6] Memasang dependensi sistem Playwright Chromium..."
if [[ -x "${VENV_DIR}/bin/playwright" ]]; then
  "${VENV_DIR}/bin/playwright" install-deps chromium
elif command -v playwright >/dev/null 2>&1; then
  playwright install-deps chromium
else
  echo "PERINGATAN: CLI 'playwright' belum ditemukan."
  echo "Pastikan Anda sudah menginstal requirements.txt di virtualenv, lalu jalankan:"
  echo "  ${VENV_DIR}/bin/playwright install-deps chromium"
fi

echo "[4/6] Menyiapkan user layanan non-root (${APP_USER}) untuk prinsip least privilege..."
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  useradd --system --create-home --shell /usr/sbin/nologin "${APP_USER}"
fi

echo "[5/6] Menyiapkan hak akses direktori profil & aplikasi..."
mkdir -p "${GEMINI_PROFILE_DIR}"
chown -R "${APP_USER}:${APP_USER}" "${GEMINI_PROFILE_DIR}"
chmod 700 "${GEMINI_PROFILE_DIR}"
if [[ -d "${APP_DIR}" ]]; then
  chown -R "${APP_USER}:${APP_USER}" "${APP_DIR}"
  if [[ -f "${APP_DIR}/.env" ]]; then
    chmod 600 "${APP_DIR}/.env"
  fi
fi

echo "[6/6] Selesai!"
cat <<EOF

================================================================================
LANGKAH 1 — LOGIN PERTAMA KALI KE AKUN GEMINI PLUS VIA VNC SEMENTARA (AMAN)
================================================================================
Jalankan perintah berikut di LXC agar sesi Google tersimpan di ${GEMINI_PROFILE_DIR}
dengan kepemilikan user non-root '${APP_USER}' serta VNC terproteksi password acak:

  1) Dari laptop (Windows/Mac), buka SSH tunnel ke LXC:
       ssh -L 5900:127.0.0.1:5900 root@<IP-LXC>

  2) Di terminal LXC, buat password VNC sementara lalu jalankan Xvfb, x11vnc, & Chrome:
       VNC_PASS="\$(openssl rand -hex 8)"
       echo "Password VNC sementara: \${VNC_PASS}"
       Xvfb :99 -screen 0 1280x800x24 &
       XVFB_PID=\$!
       x11vnc -display :99 -localhost -passwd "\${VNC_PASS}" -forever -shared &
       VNC_PID=\$!
       su -s /bin/bash "${APP_USER}" -c 'DISPLAY=:99 google-chrome-stable \
         --user-data-dir=${GEMINI_PROFILE_DIR} \
         --no-sandbox \
         --disable-dev-shm-usage \
         --disable-gpu \
         --disable-blink-features=AutomationControlled \
         --no-first-run \
         --no-default-browser-check \
         --window-position=0,0 \
         --window-size=1280,800 \
         "https://gemini.google.com/app"'

  3) Buka TigerVNC / RealVNC Viewer di laptop -> hubungkan ke: 127.0.0.1:5900
     Masukkan password VNC sementara di atas, lalu login ke akun Google Gemini Plus Anda.

  4) Setelah login berhasil, tutup jendela Chrome dengan rapi (Ctrl+C), lalu hentikan
     VNC & Xvfb sementara:
       kill "\${VNC_PID}" "\${XVFB_PID}" 2>/dev/null || true

================================================================================
LANGKAH 2 — KONFIGURASI SYSTEMD NON-ROOT & LOCKFILE PRODUKSI
================================================================================
Contoh konfigurasi /etc/systemd/system/ljk-api.service (user non-root):
  [Service]
  User=${APP_USER}
  Group=${APP_USER}
  WorkingDirectory=${APP_DIR}
  EnvironmentFile=${APP_DIR}/.env
  ExecStart=/usr/bin/xvfb-run -a --server-args="-screen 0 1280x800x24" ${VENV_DIR}/bin/uvicorn app.main:app --host 0.0.0.0 --port 8000
  Restart=always
  RestartSec=3
  TimeoutStopSec=15

Catatan keamanan:
  - Pastikan izin file rahasia: chmod 600 ${APP_DIR}/.env && chmod 700 ${GEMINI_PROFILE_DIR}
  - Jalankan hanya 1 worker Uvicorn (default) agar 1 profil browser & asyncio.Lock aman.
  - Kunci versi paket produksi setelah instalasi:
      ${VENV_DIR}/bin/pip freeze > ${APP_DIR}/requirements.lock
================================================================================
EOF
