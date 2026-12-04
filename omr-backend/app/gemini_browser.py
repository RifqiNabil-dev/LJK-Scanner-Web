import asyncio
import json
import logging
import os
from pathlib import Path
import re
import time
from typing import Any, Literal

import httpx

logger = logging.getLogger("omr-backend")

GEMINI_APP_URL = "https://gemini.google.com/app"
DEFAULT_PROFILE_DIR = "/opt/gemini-profile"
DEFAULT_MAX_SCANS_PER_SESSION = 12
DEFAULT_RESPONSE_TIMEOUT_SECONDS = 120
DEFAULT_MEDIUM_TIMEOUT_SECONDS = 90
DEFAULT_MEDIUM_FIRST_JSON_TIMEOUT_SECONDS = 50
DEFAULT_MAX_ATTEMPTS = 3
DEFAULT_QUEUE_TIMEOUT_SECONDS = 15
DEFAULT_MAX_QUEUE_WAITERS = 3
CHROME_CRASH_LOCK_FILES = ("SingletonLock", "SingletonSocket", "SingletonCookie")

ScanType = Literal["answer_key", "student"]

_JSON_OBJECT_RE = re.compile(r"\{.*\}", re.DOTALL)
_SECRET_REDACT_RE = re.compile(
    r"(bot\d+:[A-Za-z0-9_-]+|Bearer\s+[A-Za-z0-9._-]+|/tmp/ljk_[^\s'\"`]+)",
    re.IGNORECASE,
)
_SIGN_IN_TEXT_RE = re.compile(r"^\s*(sign\s*in|log\s*in|masuk)\s*$", re.IGNORECASE)
_MODE_PILL_RE = re.compile(
    r"\b(hydrogen|otomatis|auto|low|rendah|neon|carbon|pro|flash|thinking|fast)\b",
    re.IGNORECASE,
)
_SUBMENU_TRIGGER_RE = re.compile(
    r"(tingkat\s+penalaran|thinking\s+level|reasoning\s+(level|effort))",
    re.IGNORECASE,
)


def _env_int(name: str, default: int, minimum: int = 1) -> int:
    raw = os.getenv(name, "").strip()
    if raw.isdigit():
        return max(minimum, int(raw))
    return default


async def send_telegram_alert(message: str) -> bool:
    """Kirim notifikasi Telegram ke admin jika TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID diatur."""
    bot_token = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.getenv("TELEGRAM_CHAT_ID", "").strip()
    if not bot_token or not chat_id:
        logger.debug("Konfigurasi Telegram belum diisi; notifikasi dilewati.")
        return False

    url = f"https://api.telegram.org/bot{bot_token}/sendMessage"
    payload = {
        "chat_id": chat_id,
        "text": message,
        "disable_web_page_preview": True,
    }
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=payload)
            if resp.status_code >= 400:
                logger.warning(
                    "Gagal mengirim notifikasi Telegram (HTTP %s).",
                    resp.status_code,
                )
                return False
        return True
    except Exception as exc:
        # Jangan mencetak str(exc) karena httpx dapat menyertakan URL berisi TELEGRAM_BOT_TOKEN
        logger.warning(
            "Kesalahan jaringan saat mengirim notifikasi Telegram (%s).",
            type(exc).__name__,
        )
        return False


class GeminiWebScanner:
    """Mesin pemindai lembar jawaban berbasis Playwright Persistent Browser (Gemini App)."""

    def __init__(
        self,
        profile_dir: str | None = None,
        max_scans_per_session: int | None = None,
    ) -> None:
        self.profile_dir = (
            profile_dir
            or os.getenv("GEMINI_PROFILE_DIR", DEFAULT_PROFILE_DIR).strip()
            or DEFAULT_PROFILE_DIR
        )
        self.max_scans_per_session = (
            max(1, max_scans_per_session)
            if max_scans_per_session is not None
            else _env_int("GEMINI_MAX_SCANS_PER_SESSION", DEFAULT_MAX_SCANS_PER_SESSION)
        )
        self.response_timeout_seconds = float(
            _env_int(
                "GEMINI_WEB_TIMEOUT_SECONDS",
                DEFAULT_RESPONSE_TIMEOUT_SECONDS,
                minimum=30,
            )
        )
        self.medium_timeout_seconds = float(
            _env_int(
                "GEMINI_MEDIUM_TIMEOUT_SECONDS",
                DEFAULT_MEDIUM_TIMEOUT_SECONDS,
                minimum=25,
            )
        )
        self.medium_first_json_timeout_seconds = float(
            _env_int(
                "GEMINI_MEDIUM_FIRST_JSON_TIMEOUT_SECONDS",
                DEFAULT_MEDIUM_FIRST_JSON_TIMEOUT_SECONDS,
                minimum=20,
            )
        )
        self.max_attempts = _env_int(
            "GEMINI_MAX_ATTEMPTS",
            DEFAULT_MAX_ATTEMPTS,
            minimum=1,
        )
        self.queue_timeout_seconds = float(
            _env_int(
                "GEMINI_QUEUE_TIMEOUT_SECONDS",
                DEFAULT_QUEUE_TIMEOUT_SECONDS,
                minimum=3,
            )
        )
        self.max_queue_waiters = _env_int(
            "GEMINI_MAX_QUEUE_WAITERS",
            DEFAULT_MAX_QUEUE_WAITERS,
            minimum=1,
        )
        self.thinking_mode = (
            os.getenv("GEMINI_THINKING_MODE", "Medium").strip() or "Medium"
        )
        self.active_thinking_mode: str = self.thinking_mode

        self.playwright: Any = None
        self.context: Any = None
        self.page: Any = None

        self.lock = asyncio.Lock()
        self._waiting_count: int = 0
        self.is_logged_in: bool = False
        self.fallback_alert_sent: bool = False
        self.student_scan_count: int = 0
        self.force_new_chat: bool = True
        self.active_session_key: str | None = None

    @property
    def is_browser_healthy(self) -> bool:
        """True hanya jika sesi login valid DAN tab browser persisten masih terbuka."""
        return bool(
            self.is_logged_in
            and self.page is not None
            and not self.page.is_closed()
        )

    def _cleanup_crash_locks(self) -> None:
        """Hapus file sisa crash Chrome agar profil persisten bisa start ulang pasca mati listrik."""
        profile_path = Path(self.profile_dir)
        profile_path.mkdir(parents=True, exist_ok=True)
        for filename in CHROME_CRASH_LOCK_FILES:
            target = profile_path / filename
            # Gunakan lexists/is_symlink karena SingletonLock di Linux biasanya berupa symlink
            if target.is_symlink() or target.exists():
                try:
                    target.unlink(missing_ok=True)
                    logger.info("Membersihkan file lock sisa crash Chrome: %s", target)
                except OSError as exc:
                    logger.warning("Gagal menghapus %s: %s", target, exc)

    async def start(self) -> None:
        """Inisialisasi Playwright Persistent Context hemat RAM dengan 1 tab persisten."""
        async with self.lock:
            if self.context is not None and self.page is not None and not self.page.is_closed():
                return

            try:
                from playwright.async_api import async_playwright  # type: ignore[import-not-found]
            except ImportError as exc:
                raise RuntimeError(
                    "Paket 'playwright' belum terpasang. Jalankan: pip install playwright"
                ) from exc

            self._cleanup_crash_locks()

            self.playwright = await async_playwright().start()
            try:
                self.context = await self.playwright.chromium.launch_persistent_context(
                    user_data_dir=self.profile_dir,
                    channel="chrome",
                    headless=False,
                    viewport={"width": 1280, "height": 800},
                    args=[
                        "--no-sandbox",
                        "--disable-dev-shm-usage",
                        "--disable-gpu",
                        "--disable-blink-features=AutomationControlled",
                    ],
                )
            except Exception:
                await self.playwright.stop()
                self.playwright = None
                raise

            pages = list(self.context.pages)
            if pages:
                self.page = pages[0]
                for extra_page in pages[1:]:
                    try:
                        await extra_page.close()
                    except Exception:
                        pass
            else:
                self.page = await self.context.new_page()

            self.force_new_chat = True
            self.student_scan_count = 0
            logger.info(
                "GeminiWebScanner browser dimulai (profile=%s, max_scans_per_session=%d)",
                self.profile_dir,
                self.max_scans_per_session,
            )

    async def stop(self) -> None:
        """Tutup browser persisten dan Playwright dengan rapi."""
        async with self.lock:
            if self.context is not None:
                try:
                    await self.context.close()
                except Exception as exc:
                    logger.warning("Kesalahan saat menutup context browser Gemini: %s", exc)
                self.context = None
                self.page = None
            if self.playwright is not None:
                try:
                    await self.playwright.stop()
                except Exception as exc:
                    logger.warning("Kesalahan saat menghentikan Playwright: %s", exc)
                self.playwright = None
            self.is_logged_in = False
            self.active_session_key = None

    async def notify_fallback(self, reason: str) -> None:
        """Kirim peringatan Telegram 1x (anti-spam) saat sistem beralih ke fallback AI Studio."""
        redacted = _SECRET_REDACT_RE.sub("[REDACTED]", reason.strip())
        clean_reason = " ".join(redacted.split())[:240] or "Kesalahan tidak diketahui"
        if self.fallback_alert_sent:
            logger.info(
                "Fallback AI Studio aktif (notifikasi Telegram sudah dikirim sebelumnya): %s",
                clean_reason,
            )
            return

        self.fallback_alert_sent = True
        message = (
            "⚠️ [Ruang Koreksi] Beralih ke Model Cadangan\n\n"
            f"Alasan: {clean_reason}\n"
            "Pemindaian sementara menggunakan Google AI Studio (akurasi tulisan tangan lebih rendah dari Gemini App)."
        )
        sent = await send_telegram_alert(message)
        logger.warning(
            "Fallback ke AI Studio dipicu (telegram_sent=%s): %s",
            sent,
            clean_reason,
        )

    async def _has_sign_in_prompt(self) -> bool:
        """Deteksi keberadaan tombol/tautan Sign in / Login yang terlihat di halaman."""
        if self.page is None or self.page.is_closed():
            return True

        selectors = (
            'a[href*="accounts.google.com/ServiceLogin"]',
            'a[href*="accounts.google.com/v3/signin"]',
            'button:has-text("Sign in")',
            'a:has-text("Sign in")',
            'button:has-text("Login")',
            'a:has-text("Login")',
            'button:has-text("Masuk")',
            'a:has-text("Masuk")',
        )
        for selector in selectors:
            try:
                locator = self.page.locator(selector)
                count = await locator.count()
                for idx in range(min(count, 3)):
                    item = locator.nth(idx)
                    if not await item.is_visible():
                        continue
                    if "accounts.google.com" in selector:
                        return True
                    text = (await item.inner_text() or "").strip()
                    if _SIGN_IN_TEXT_RE.match(text):
                        return True
            except Exception:
                continue
        return False

    async def _check_logged_in(self, navigate_if_blank: bool = True) -> bool:
        """Periksa status login sesi Gemini Web; kirim peringatan Telegram jika terputus."""
        if self.page is None or self.page.is_closed():
            self.is_logged_in = False
            await self.notify_fallback(
                "Browser Gemini Web belum aktif — beralih ke AI Studio"
            )
            return False

        try:
            current_url = (self.page.url or "").strip()
            if navigate_if_blank and (
                not current_url
                or current_url == "about:blank"
                or ("gemini.google.com" not in current_url and "accounts.google.com" not in current_url)
            ):
                await self.page.goto(
                    GEMINI_APP_URL,
                    wait_until="domcontentloaded",
                    timeout=30_000,
                )
                await self.page.wait_for_timeout(1500)
                current_url = (self.page.url or "").strip()

            if "accounts.google.com" in current_url.lower():
                self.is_logged_in = False
                await self.notify_fallback(
                    "Sesi akun Google terputus (logout) — silakan login ulang via VNC"
                )
                return False

            if await self._has_sign_in_prompt():
                self.is_logged_in = False
                await self.notify_fallback(
                    "Sesi akun Google terputus (logout) — silakan login ulang via VNC"
                )
                return False

            self.is_logged_in = True
            return True
        except Exception as exc:
            self.is_logged_in = False
            await self.notify_fallback(f"Gagal memeriksa sesi Gemini Web: {exc}")
            return False

    async def _dismiss_overlays(self) -> None:
        """Tutup overlay/backdrop Angular CDK (menu unggah, popup sambutan, dropdown) yang menghalangi klik."""
        if self.page is None or self.page.is_closed():
            return

        backdrop = self.page.locator(".cdk-overlay-backdrop.cdk-overlay-backdrop-showing")
        for _ in range(3):
            try:
                if await backdrop.count() == 0 or not await backdrop.first.is_visible():
                    return
            except Exception:
                return

            # 1. Tutup menu/dropdown dengan Escape
            try:
                await self.page.keyboard.press("Escape")
                await self.page.wait_for_timeout(250)
                if await backdrop.count() == 0 or not await backdrop.first.is_visible():
                    return
            except Exception:
                pass

            # 2. Jika masih ada dialog modal (misal popup sambutan/info), klik tombol tutupnya
            dismiss_selectors = (
                '.cdk-overlay-container button[aria-label*="Tutup" i]',
                '.cdk-overlay-container button[aria-label*="Close" i]',
                '.cdk-overlay-container button:has-text("Tutup")',
                '.cdk-overlay-container button:has-text("Mengerti")',
                '.cdk-overlay-container button:has-text("Lain kali")',
                '.cdk-overlay-container button:has-text("Nanti")',
                '.cdk-overlay-container button:has-text("Got it")',
                '.cdk-overlay-container button:has-text("Not now")',
                '.cdk-overlay-container button:has-text("Close")',
                '.cdk-overlay-container button:has-text("OK")',
            )
            clicked_dialog_btn = False
            for sel in dismiss_selectors:
                try:
                    btn = self.page.locator(sel).first
                    if await btn.count() > 0 and await btn.is_visible():
                        await btn.click(timeout=2_000)
                        clicked_dialog_btn = True
                        await self.page.wait_for_timeout(250)
                        break
                except Exception:
                    continue

            if clicked_dialog_btn:
                continue

            # 3. Fallback: klik langsung pada backdrop agar menu CDK tertutup
            try:
                await backdrop.first.click(position={"x": 10, "y": 10}, force=True, timeout=2_000)
                await self.page.wait_for_timeout(250)
            except Exception:
                break

    async def _select_thinking_mode(self, thinking_mode: str = "Medium") -> None:
        """Ubah tingkat penalaran (mis. Hydrogen -> Tingkat penalaran -> Menengah/Medium) secara aman."""
        if self.page is None:
            return
        try:
            # Tunggu kotak input & tombol pemilih model (dirender asinkron setelah halaman terbuka)
            try:
                await self.page.locator('div[contenteditable="true"]').first.wait_for(
                    state="visible",
                    timeout=10_000,
                )
            except Exception:
                pass

            trigger_candidates = (
                self.page.locator("bard-mode-switcher button"),
                self.page.locator("bard-mode-switcher"),
                self.page.locator('[data-test-id*="bard-mode" i]'),
                self.page.locator('[data-test-id*="mode-switcher" i] button'),
                self.page.locator('button:has-text("Hydrogen")'),
                self.page.locator('[role="button"]:has-text("Hydrogen")'),
                self.page.get_by_text("Hydrogen", exact=True),
                self.page.locator('button:has-text("Otomatis")'),
                self.page.get_by_text("Otomatis", exact=True),
                self.page.locator('button:has-text("Auto")'),
                self.page.get_by_text("Auto", exact=True),
                self.page.get_by_role("button", name=_MODE_PILL_RE),
                self.page.locator('[aria-haspopup="menu"]:has-text("Hydrogen")'),
                self.page.locator('[aria-haspopup="menu"]:has-text("Low")'),
                self.page.locator('[aria-haspopup="menu"]:has-text("Rendah")'),
            )

            mode_trigger = None
            wait_deadline = time.monotonic() + 5.0
            while time.monotonic() < wait_deadline and mode_trigger is None:
                for candidate in trigger_candidates:
                    try:
                        if await candidate.count() > 0 and await candidate.first.is_visible():
                            mode_trigger = candidate.first
                            break
                    except Exception:
                        continue
                if mode_trigger is None:
                    await self.page.wait_for_timeout(250)

            if mode_trigger is None:
                try:
                    visible_btns = await self.page.evaluate(
                        """() => Array.from(document.querySelectorAll('button, [role="button"]'))
                            .filter(el => el.offsetParent !== null)
                            .map(el => (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' '))
                            .filter(Boolean)
                            .slice(0, 20)"""
                    )
                except Exception:
                    visible_btns = []
                logger.warning(
                    "Dropdown mode berpikir tidak ditemukan; tombol terlihat: %s",
                    visible_btns,
                )
                return

            trigger_label = ""
            try:
                trigger_label = " ".join((await mode_trigger.inner_text() or "").split())
            except Exception:
                pass

            mode_lower = thinking_mode.strip().lower()
            if mode_lower == "medium":
                target_pattern = r"\b(menengah|medium|sedang)\b"
                target_texts = ("Menengah", "Medium", "Sedang")
            elif mode_lower == "high":
                target_pattern = r"\b(tinggi|high)\b"
                target_texts = ("Tinggi", "High")
            elif mode_lower == "low":
                target_pattern = r"\b(rendah|low)\b"
                target_texts = ("Rendah", "Low")
            else:
                target_pattern = rf"\b{re.escape(thinking_mode)}\b"
                target_texts = (thinking_mode,)
            target_re = re.compile(target_pattern, re.IGNORECASE)

            if trigger_label and target_re.search(trigger_label):
                logger.info(
                    "Mode berpikir Gemini Web sudah aktif pada '%s'.",
                    trigger_label,
                )
                return

            await mode_trigger.click(timeout=5_000)
            await self.page.wait_for_timeout(500)

            # Pastikan menu benar-benar terbuka (menu Gemini bisa berada di luar .cdk-overlay-container)
            menu_probe = self.page.locator(
                ':text("Tingkat penalaran"), :text("Thinking level"), :text("Reasoning level"), '
                ':text("Bantuan sehari-hari"), :text("Menengah"), :text("Medium")'
            )
            if await menu_probe.count() == 0:
                try:
                    await mode_trigger.locator("..").click(timeout=3_000)
                    await self.page.wait_for_timeout(500)
                except Exception:
                    pass

            # Tahap 2: jika ada submenu "Tingkat penalaran" / "Thinking level", buka submenunya dulu
            submenu_candidates = (
                self.page.get_by_role("menuitem", name=_SUBMENU_TRIGGER_RE),
                self.page.get_by_role("button", name=_SUBMENU_TRIGGER_RE),
                self.page.get_by_text("Tingkat penalaran", exact=False),
                self.page.get_by_text("Thinking level", exact=False),
                self.page.get_by_text("Reasoning level", exact=False),
                self.page.locator('button:has-text("Tingkat penalaran")'),
                self.page.locator('[role="menuitem"]:has-text("Tingkat penalaran")'),
            )
            for sub_cand in submenu_candidates:
                try:
                    if await sub_cand.count() > 0 and await sub_cand.first.is_visible():
                        await sub_cand.first.hover(timeout=3_000)
                        await self.page.wait_for_timeout(400)
                        target_probe = self.page.get_by_text(target_texts[0], exact=True)
                        if await target_probe.count() == 0 or not await target_probe.first.is_visible():
                            await sub_cand.first.click(timeout=3_000)
                            await self.page.wait_for_timeout(400)
                        break
                except Exception:
                    continue

            # Tahap 3: pilih opsi "Menengah" / "Medium" di seluruh halaman (termasuk popover/shadow DOM)
            option_candidates = [
                self.page.get_by_role("menuitem", name=target_re),
                self.page.get_by_role("menuitemradio", name=target_re),
                self.page.get_by_role("option", name=target_re),
                self.page.get_by_role("button", name=target_re),
            ]
            for label in target_texts:
                option_candidates.extend(
                    [
                        self.page.get_by_text(label, exact=True),
                        self.page.locator(f'button:has-text("{label}")'),
                        self.page.locator(f'[role="menuitem"]:has-text("{label}")'),
                        self.page.locator(f'[role="menuitemradio"]:has-text("{label}")'),
                    ]
                )

            for option in option_candidates:
                try:
                    count = await option.count()
                    for idx in range(count - 1, -1, -1):
                        item = option.nth(idx)
                        if await item.is_visible():
                            await item.click(timeout=5_000)
                            await self.page.wait_for_timeout(300)
                            await self._dismiss_overlays()
                            logger.info(
                                "Mode berpikir Gemini Web disetel ke '%s' (trigger='%s').",
                                thinking_mode,
                                trigger_label,
                            )
                            return
                except Exception:
                    continue

            try:
                visible_menu_items = await self.page.evaluate(
                    """() => Array.from(document.querySelectorAll('[role="menu"] *, [role="listbox"] *, [popover] *, .cdk-overlay-container *'))
                        .filter(el => el.children.length === 0 && el.offsetParent !== null)
                        .map(el => (el.innerText || '').trim().replace(/\\s+/g, ' '))
                        .filter(Boolean)
                        .slice(0, 20)"""
                )
            except Exception:
                visible_menu_items = []

            # Tutup menu jika opsi target tidak ditemukan agar tidak menghalangi input
            await self._dismiss_overlays()
            logger.warning(
                "Opsi mode berpikir '%s' tidak ditemukan (trigger='%s', isi menu=%s).",
                thinking_mode,
                trigger_label,
                visible_menu_items,
            )
        except Exception as exc:
            await self._dismiss_overlays()
            logger.warning(
                "Gagal mengganti mode berpikir ke '%s' (tetap melanjutkan scan): %s",
                thinking_mode,
                exc,
            )

    async def _start_fresh_chat(self, thinking_mode: str = "Medium") -> None:
        """Mulai chat baru di tab yang sama untuk membersihkan memori DOM & atur thinking mode."""
        if self.page is None or self.page.is_closed():
            raise RuntimeError("Tab browser Gemini Web tidak tersedia.")

        await self.page.goto(
            GEMINI_APP_URL,
            wait_until="domcontentloaded",
            timeout=30_000,
        )
        await self.page.wait_for_timeout(1200)

        logged_in = await self._check_logged_in(navigate_if_blank=False)
        if not logged_in:
            raise RuntimeError(
                "Sesi akun Google terputus (logout) — silakan login ulang via VNC"
            )

        await self._dismiss_overlays()
        await self._select_thinking_mode(thinking_mode)
        self.active_thinking_mode = thinking_mode
        self.student_scan_count = 0
        self.force_new_chat = False

    async def _upload_image(self, image_path: str) -> None:
        """Unggah file gambar melalui input[type=file] atau fallback tombol unggah Gemini."""
        if self.page is None:
            raise RuntimeError("Tab browser Gemini Web tidak tersedia.")

        file_input = self.page.locator('input[type="file"]')
        uploaded = False

        if await file_input.count() > 0:
            await file_input.first.set_input_files(image_path)
            uploaded = True
        else:
            upload_button_selectors = (
                'button[aria-label*="Upload" i]',
                'button[aria-label*="Unggah" i]',
                'button[aria-label*="Add file" i]',
                'button[aria-label*="Tambah file" i]',
                'button[aria-label*="Add image" i]',
                'button[aria-label*="Tambah gambar" i]',
                'button[aria-label*="Open upload" i]',
                'button.upload-card-button',
                'button[mattooltip*="Upload" i]',
                'button[mattooltip*="Unggah" i]',
            )
            clicked_trigger = False
            for selector in upload_button_selectors:
                try:
                    btn = self.page.locator(selector).first
                    if await btn.count() > 0 and await btn.is_visible():
                        await btn.click(timeout=5_000)
                        clicked_trigger = True
                        await self.page.wait_for_timeout(400)
                        break
                except Exception:
                    continue

            if await file_input.count() > 0:
                await file_input.first.set_input_files(image_path)
                uploaded = True
            elif clicked_trigger:
                menu_item_selectors = (
                    'button:has-text("Upload files")',
                    'button:has-text("Upload file")',
                    'button:has-text("Unggah file")',
                    'button:has-text("Upload from computer")',
                    'button:has-text("Unggah dari komputer")',
                    '[role="menuitem"]:has-text("Upload")',
                    '[role="menuitem"]:has-text("Unggah")',
                )
                for menu_sel in menu_item_selectors:
                    try:
                        menu_btn = self.page.locator(menu_sel).first
                        if await menu_btn.count() > 0 and await menu_btn.is_visible():
                            async with self.page.expect_file_chooser(timeout=5_000) as fc_info:
                                await menu_btn.click(timeout=5_000)
                            file_chooser = await fc_info.value
                            await file_chooser.set_files(image_path)
                            uploaded = True
                            break
                    except Exception:
                        continue

        if not uploaded:
            await self._dismiss_overlays()
            raise RuntimeError(
                "Elemen unggah gambar (input[type='file']) tidak ditemukan di halaman Gemini."
            )

        # Pastikan menu unggah Angular CDK (backdrop) tertutup setelah file dipilih
        await self._dismiss_overlays()

        # Tunggu preview gambar siap di DOM
        preview_selectors = (
            'img[src^="blob:"]',
            'img[src^="data:image"]',
            '[data-test-id*="image-preview"]',
            'uploader-file-preview',
            '.file-preview',
        )
        preview_ready = False
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            for selector in preview_selectors:
                try:
                    loc = self.page.locator(selector)
                    if await loc.count() > 0 and await loc.last.is_visible():
                        preview_ready = True
                        break
                except Exception:
                    continue
            if preview_ready:
                break
            await self.page.wait_for_timeout(250)

        # Tunggu indikator progress/spinner upload di area input benar-benar hilang
        # agar foto sudah 100% selesai terunggah ke server Google sebelum tombol Kirim ditekan
        spinner_selectors = (
            'uploader-file-preview mat-progress-spinner',
            'uploader-file-preview mat-progress-bar',
            'uploader-file-preview [role="progressbar"]',
            '.input-area-container mat-progress-spinner',
            '.input-area-container mat-progress-bar',
            '.input-area-container [role="progressbar"]',
            '[data-test-id*="upload"] [role="progressbar"]',
            '.file-preview [role="progressbar"]',
            '.file-preview mat-progress-spinner',
        )
        upload_deadline = time.monotonic() + 20.0
        while time.monotonic() < upload_deadline:
            still_uploading = False
            for sp_sel in spinner_selectors:
                try:
                    sp = self.page.locator(sp_sel)
                    if await sp.count() > 0 and await sp.first.is_visible():
                        still_uploading = True
                        break
                except Exception:
                    continue
            if not still_uploading:
                break
            await self.page.wait_for_timeout(300)

        # Jeda singkat agar token gambar selesai diproses di server sebelum menekan Kirim
        await self.page.wait_for_timeout(2000 if preview_ready else 3000)

    async def _get_response_elements(self) -> tuple[str, int]:
        """Temukan selector elemen respons model dan jumlah respons yang sudah ada."""
        if self.page is None:
            return ("model-response", 0)
        for selector in (
            "model-response",
            "response-container",
            ".model-response-text",
            '[data-message-author-role="model"]',
        ):
            try:
                count = await self.page.locator(selector).count()
                if count > 0:
                    return (selector, count)
            except Exception:
                continue
        return ("model-response", 0)

    async def _is_generating(self) -> bool:
        """Cek apakah tombol Stop / Hentikan sedang tampil di layar."""
        if self.page is None:
            return False
        stop_selectors = (
            'button[aria-label*="Stop" i]',
            'button[aria-label*="Hentikan" i]',
            'button[aria-label*="Berhenti" i]',
            'button[mattooltip*="Stop" i]',
            'button[mattooltip*="Hentikan" i]',
            'button[mattooltip*="Berhenti" i]',
            'button.send-button.stop',
        )
        for selector in stop_selectors:
            try:
                loc = self.page.locator(selector)
                if await loc.count() > 0 and await loc.first.is_visible():
                    return True
            except Exception:
                continue
        return False

    async def _read_latest_response_text(self, selector: str, min_count: int) -> str:
        """Ambil teks dari respons terbaru AI (hindari blok proses berpikir & hindari hang 30s)."""
        if self.page is None:
            return ""

        candidate_selectors = (
            [selector]
            if min_count > 1
            else [selector]
            + [
                s
                for s in (
                    "model-response",
                    "response-container",
                    ".model-response-text",
                    '[data-message-author-role="model"]',
                )
                if s != selector
            ]
        )
        for sel in candidate_selectors:
            try:
                loc = self.page.locator(sel)
                count = await loc.count()
                if count >= max(1, min_count):
                    latest = loc.nth(count - 1)
                    # 1. Jika Gemini membungkus JSON di dalam blok <code>, baca langsung
                    code_blocks = latest.locator(
                        "message-content pre code, message-content code-block code, .markdown pre code, code-block code, pre code"
                    )
                    code_count = await code_blocks.count()
                    if code_count > 0:
                        for idx in range(code_count - 1, -1, -1):
                            try:
                                code_text = (
                                    await code_blocks.nth(idx).inner_text(timeout=2_000) or ""
                                ).strip()
                                if "{" in code_text and "}" in code_text:
                                    return code_text
                            except Exception:
                                continue

                    # 2. Konten jawaban utama di dalam <message-content> (bukan model-thoughts)
                    for inner_sel in (
                        "message-content .markdown",
                        "message-content",
                        "structured-content-container .markdown",
                        ".response-container-content .markdown",
                        ".markdown",
                        ".response-content",
                    ):
                        inner = latest.locator(inner_sel)
                        inner_count = await inner.count()
                        if inner_count > 0:
                            for idx in range(inner_count - 1, -1, -1):
                                try:
                                    node = inner.nth(idx)
                                    if not await node.is_visible():
                                        continue
                                    text = (await node.inner_text(timeout=2_000) or "").strip()
                                    if text:
                                        return text
                                except Exception:
                                    continue

                    # 3. Fallback: baca inner_text langsung HANYA jika sudah berisi tanda '{' (hindari teks 'Tampilkan proses berpikir')
                    try:
                        text = (await latest.inner_text(timeout=2_000) or "").strip()
                        if text and "{" in text:
                            return text
                    except Exception:
                        text = (await latest.text_content(timeout=2_000) or "").strip()
                        if text and "{" in text:
                            return text
            except Exception:
                continue
        return ""

    async def _try_click_send_button(self) -> bool:
        """Klik tombol Kirim/Send jika terlihat dan sudah aktif (unggah gambar selesai)."""
        if self.page is None:
            return False
        send_selectors = (
            'button[aria-label*="Kirim" i]',
            'button[aria-label*="Send" i]',
            'button.send-button',
        )
        for send_sel in send_selectors:
            try:
                btn = self.page.locator(send_sel).first
                if await btn.count() == 0 or not await btn.is_visible():
                    continue
                if not await btn.is_enabled():
                    continue
                aria_disabled = (await btn.get_attribute("aria-disabled") or "").lower()
                if aria_disabled == "true":
                    continue
                await btn.click(timeout=3_000)
                return True
            except Exception:
                continue
        return False

    async def _stop_generation(self) -> None:
        """Klik tombol Stop / Hentikan respons jika Gemini sedang macet memproses."""
        if self.page is None or self.page.is_closed():
            return
        stop_selectors = (
            'button[aria-label*="Stop" i]',
            'button[aria-label*="Hentikan" i]',
            'button[aria-label*="Berhenti" i]',
            'button[mattooltip*="Stop" i]',
            'button[mattooltip*="Hentikan" i]',
            'button[mattooltip*="Berhenti" i]',
            'button.send-button.stop',
        )
        for selector in stop_selectors:
            try:
                loc = self.page.locator(selector).first
                if await loc.count() > 0 and await loc.is_visible():
                    await loc.click(timeout=3_000)
                    await self.page.wait_for_timeout(400)
                    return
            except Exception:
                continue

    async def _wait_for_response(
        self,
        prev_selector: str,
        prev_count: int,
        timeout_seconds: float,
        first_json_timeout_seconds: float | None = None,
        editor: Any = None,
    ) -> str:
        """Tunggu respons AI hingga selesai streaming & stabil."""
        if self.page is None:
            raise RuntimeError("Tab browser Gemini Web tidak tersedia.")

        deadline = time.monotonic() + timeout_seconds
        saw_generation = False
        last_text = ""
        stable_ticks = 0
        retry_submit_count = 0
        expected_min_count = prev_count + 1
        loop_started = time.monotonic()

        while time.monotonic() < deadline:
            if "accounts.google.com" in (self.page.url or "").lower():
                self.is_logged_in = False
                raise RuntimeError(
                    "Sesi akun Google terputus (logout) saat memproses jawaban — silakan login ulang via VNC"
                )

            generating = await self._is_generating()
            current_text = await self._read_latest_response_text(
                prev_selector, expected_min_count
            )

            # Jika 3-9 detik pertama belum ada tanda mulai & prompt masih tertahan di kotak input, kirim ulang
            if (
                editor is not None
                and not generating
                and not saw_generation
                and not current_text
                and retry_submit_count < 3
                and (time.monotonic() - loop_started) >= (3.0 * (retry_submit_count + 1))
            ):
                try:
                    editor_text = (await editor.inner_text(timeout=2_000) or "").strip()
                    if len(editor_text) > 20:
                        retry_submit_count += 1
                        logger.info(
                            "Prompt masih di kotak input (upload gambar baru selesai); mencoba kirim ulang #%d.",
                            retry_submit_count,
                        )
                        if not await self._try_click_send_button():
                            await editor.press("Enter")
                except Exception:
                    pass

            if current_text:
                if current_text == last_text:
                    stable_ticks += 1
                else:
                    last_text = current_text
                    stable_ticks = 0

            if generating:
                saw_generation = True
                # Deteksi dini macet saat fase thinking (belum menulis '{' sama sekali)
                if (
                    first_json_timeout_seconds is not None
                    and (time.monotonic() - loop_started) >= first_json_timeout_seconds
                    and "{" not in current_text
                ):
                    logger.warning(
                        "Gemini Web tidak kunjung mulai menulis JSON dalam %d detik (masih di fase thinking); menghentikan proses.",
                        int(first_json_timeout_seconds),
                    )
                    await self._stop_generation()
                    raise TimeoutError(
                        f"Gemini Web macet di fase berpikir lebih dari {int(first_json_timeout_seconds)} detik."
                    )
                # Pengaman: jika selector Stop false-positive tapi JSON lengkap sudah stabil >= 8 detik
                if (
                    current_text
                    and stable_ticks >= 20
                    and self._try_parse_dict(current_text) is not None
                ):
                    return current_text
                await self.page.wait_for_timeout(400)
                continue

            if current_text:
                has_json_braces = "{" in current_text and "}" in current_text
                if has_json_braces:
                    if saw_generation and stable_ticks >= 3:
                        return current_text
                    if not saw_generation and stable_ticks >= 5:
                        return current_text
                elif stable_ticks >= 25:
                    return current_text

            await self.page.wait_for_timeout(400)

        if last_text and self._try_parse_dict(last_text) is not None:
            return last_text

        editor_leftover = -1
        if editor is not None:
            try:
                editor_leftover = len((await editor.inner_text(timeout=2_000) or "").strip())
            except Exception:
                editor_leftover = -1
        try:
            still_generating = await self._is_generating()
            dom_diag = await self.page.evaluate(
                """() => ({
                    url: location.href,
                    modelResponse: document.querySelectorAll('model-response').length,
                    responseContainer: document.querySelectorAll('response-container').length,
                    messageContent: document.querySelectorAll('message-content').length,
                    markdown: document.querySelectorAll('.markdown').length,
                    tailText: (document.body.innerText || '').trim().slice(-240).replace(/\\s+/g, ' ')
                })"""
            )
            await self._save_debug_screenshot_if_enabled()
        except Exception:
            still_generating = None
            dom_diag = {}
        logger.warning(
            "Timeout Gemini Web (saw_generation=%s, still_generating=%s, last_text_len=%d, editor_leftover=%d, prev_count=%d, dom=%s).",
            saw_generation,
            still_generating,
            len(last_text),
            editor_leftover,
            prev_count,
            dom_diag,
        )
        raise TimeoutError(
            f"Timeout menunggu respons Gemini Web lebih dari {int(timeout_seconds)} detik."
        )

    async def _send_prompt_and_wait(
        self,
        prompt: str,
        prev_selector: str,
        prev_count: int,
        timeout_seconds: float | None = None,
        first_json_timeout_seconds: float | None = None,
    ) -> str:
        """Isi kotak input Gemini, tunggu unggahan siap & kirim, lalu tunggu respons selesai."""
        if self.page is None:
            raise RuntimeError("Tab browser Gemini Web tidak tersedia.")
        effective_timeout = (
            timeout_seconds
            if timeout_seconds is not None
            else self.response_timeout_seconds
        )

        await self._dismiss_overlays()
        editor = self.page.locator(
            'div[contenteditable="true"][role="textbox"], .ql-editor[contenteditable="true"], div[contenteditable="true"]'
        ).first
        await editor.wait_for(state="visible", timeout=15_000)
        await editor.click(timeout=5_000)
        await editor.fill(prompt)

        # Tunggu hingga tombol Kirim aktif (menandakan upload foto ke server Google sudah selesai)
        sent = False
        send_wait_deadline = time.monotonic() + 15.0
        while time.monotonic() < send_wait_deadline:
            if await self._try_click_send_button():
                sent = True
                break
            await self.page.wait_for_timeout(300)

        if not sent:
            await editor.press("Enter")
            await self.page.wait_for_timeout(500)
            if not await self._is_generating():
                await self._try_click_send_button()

        return await self._wait_for_response(
            prev_selector=prev_selector,
            prev_count=prev_count,
            timeout_seconds=effective_timeout,
            first_json_timeout_seconds=first_json_timeout_seconds,
            editor=editor,
        )

    async def _try_retry_via_edit_prompt(
        self,
        timeout_seconds: float,
        first_json_timeout_seconds: float | None = None,
    ) -> dict[str, Any] | None:
        """Ulangi prompt di chat yang sama via tombol 'Edit perintah' (gambar sudah terunggah di server Google)."""
        if self.page is None or self.page.is_closed():
            return None

        try:
            await self._dismiss_overlays()

            # Arahkan kursor ke gelembung pesan pengguna terakhir agar tombol 'Edit perintah' muncul
            for query_sel in ("user-query", ".user-query-container", ".query-content"):
                try:
                    q = self.page.locator(query_sel)
                    if await q.count() > 0:
                        await q.last.hover(timeout=3_000)
                        await self.page.wait_for_timeout(350)
                        break
                except Exception:
                    continue

            edit_btn = None
            edit_selectors = (
                'user-query button[aria-label*="Edit" i]',
                'user-query button[mattooltip*="Edit" i]',
                'button[aria-label*="Edit perintah" i]',
                'button[aria-label*="Edit prompt" i]',
                'button[mattooltip*="Edit perintah" i]',
                'button[mattooltip*="Edit prompt" i]',
                'button[aria-label*="Edit text" i]',
            )
            for sel in edit_selectors:
                try:
                    loc = self.page.locator(sel)
                    count = await loc.count()
                    if count > 0 and await loc.nth(count - 1).is_visible():
                        edit_btn = loc.nth(count - 1)
                        break
                except Exception:
                    continue

            if edit_btn is None:
                return None

            prev_selector, _ = await self._get_response_elements()

            await edit_btn.click(timeout=3_000)
            await self.page.wait_for_timeout(400)

            edit_box = None
            for box_sel in (
                'user-query textarea',
                '.edit-container textarea',
                'textarea[aria-label*="Edit" i]',
                'textarea',
            ):
                try:
                    loc = self.page.locator(box_sel)
                    count = await loc.count()
                    if count > 0 and await loc.nth(count - 1).is_visible():
                        edit_box = loc.nth(count - 1)
                        break
                except Exception:
                    continue

            if edit_box is None:
                await self._dismiss_overlays()
                return None

            current_val = await edit_box.input_value(timeout=3_000)
            # Ubah 1 karakter di akhir (tambah/hapus titik) agar tombol 'Perbarui' aktif
            if current_val.endswith("."):
                updated_val = current_val[:-1]
            else:
                updated_val = f"{current_val}."
            await edit_box.fill(updated_val)
            await self.page.wait_for_timeout(250)

            clicked_update = False
            for update_sel in (
                'button:has-text("Perbarui")',
                'button:has-text("Update")',
                'button[aria-label*="Perbarui" i]',
                'button[aria-label*="Update" i]',
            ):
                try:
                    ubtn = self.page.locator(update_sel).last
                    if (
                        await ubtn.count() > 0
                        and await ubtn.is_visible()
                        and await ubtn.is_enabled()
                    ):
                        await ubtn.click(timeout=3_000)
                        clicked_update = True
                        break
                except Exception:
                    continue

            if not clicked_update:
                await self._dismiss_overlays()
                return None

            logger.info("Mengulang prompt di chat yang sama melalui tombol 'Edit perintah'.")
            await self.page.wait_for_timeout(600)
            raw_response = await self._wait_for_response(
                prev_selector=prev_selector,
                prev_count=0,
                timeout_seconds=timeout_seconds,
                first_json_timeout_seconds=first_json_timeout_seconds,
                editor=None,
            )
            return self._extract_json_dict(raw_response)
        except (TimeoutError, ValueError):
            raise
        except Exception as exc:
            logger.info("Retry via 'Edit perintah' tidak tersedia (%s); lanjut chat baru.", exc)
            return None

    @staticmethod
    def _repair_json_text(candidate: str) -> str:
        """Perbaiki kesalahan umum JSON dari LLM (trailing comma, kutip tak ter-escape, newline mentah)."""
        # Normalisasi smart quotes yang kadang keluar di teks Bahasa Indonesia
        text = (
            candidate.replace("\u201c", '"')
            .replace("\u201d", '"')
            .replace("\u2018", "'")
            .replace("\u2019", "'")
        )
        # Hapus trailing comma sebelum } atau ]
        text = re.sub(r",\s*([}\]])", r"\1", text)

        out: list[str] = []
        in_string = False
        escaped = False
        n = len(text)

        for i, ch in enumerate(text):
            if escaped:
                out.append(ch)
                escaped = False
                continue

            if not in_string:
                if ch == '"':
                    in_string = True
                out.append(ch)
                continue

            # Di dalam string JSON
            if ch == "\\":
                out.append(ch)
                escaped = True
                continue
            if ch == "\n":
                out.append("\\n")
                continue
            if ch == "\r":
                continue
            if ch == "\t":
                out.append("\\t")
                continue
            if ch == '"':
                # Periksa karakter non-spasi berikutnya untuk membedakan penutup string vs kutip di dalam teks
                j = i + 1
                while j < n and text[j] in " \t\r\n":
                    j += 1
                next_ch = text[j] if j < n else ""

                is_closing = False
                if next_ch in ("", ":", "}", "]"):
                    is_closing = True
                elif next_ch == ",":
                    # Pastikan setelah koma diikuti struktur JSON valid (key baru, objek, angka, atau penutup)
                    k = j + 1
                    while k < n and text[k] in " \t\r\n":
                        k += 1
                    after_comma = text[k] if k < n else ""
                    if after_comma in ('"', "{", "[", "}", "]"):
                        is_closing = True

                if is_closing:
                    in_string = False
                    out.append('"')
                else:
                    out.append('\\"')
                continue

            out.append(ch)

        return "".join(out)

    @classmethod
    def _try_parse_dict(cls, text: str) -> dict[str, Any] | None:
        cleaned = text.strip()
        if not cleaned:
            return None
        for attempt in (cleaned, cls._repair_json_text(cleaned)):
            try:
                parsed = json.loads(attempt)
                if isinstance(parsed, dict):
                    return parsed
            except json.JSONDecodeError:
                pass
        return None

    @classmethod
    def _extract_json_dict(cls, raw_text: str) -> dict[str, Any]:
        """Ekstrak blok JSON yang valid dari teks respons (termasuk perbaikan kesalahan sintaks minor)."""
        # 1. Coba parse langsung keseluruhan teks
        direct = cls._try_parse_dict(raw_text)
        if direct is not None:
            return direct

        # 2. Coba parse dari blok fenced markdown (prioritaskan blok terakhir)
        fenced_blocks = re.findall(r"```(?:json)?\s*([\s\S]*?)```", raw_text, re.IGNORECASE)
        for block in reversed(fenced_blocks):
            parsed = cls._try_parse_dict(block)
            if parsed is not None:
                return parsed

        # 3. Coba raw_decode dari setiap '{' (hindari salah potong jika ada teks/blok lain)
        decoder = json.JSONDecoder()
        best_dict: dict[str, Any] | None = None
        for idx, ch in enumerate(raw_text):
            if ch != "{":
                continue
            try:
                obj, _ = decoder.raw_decode(raw_text, idx)
                if isinstance(obj, dict):
                    if "items" in obj:
                        return obj
                    best_dict = obj
            except json.JSONDecodeError:
                continue
        if best_dict is not None:
            return best_dict

        # 4. Fallback regex { ... } terluar + perbaikan JSON otomatis
        match = _JSON_OBJECT_RE.search(raw_text)
        if not match:
            preview = " ".join(raw_text.split())[:220]
            logger.warning(
                "Respons Gemini Web tidak berisi JSON (len=%d): %s",
                len(raw_text),
                preview,
            )
            raise ValueError(
                "Respons Gemini Web tidak mengandung objek JSON yang valid."
            )

        candidate = match.group(0)
        repaired_parsed = cls._try_parse_dict(candidate)
        if repaired_parsed is not None:
            return repaired_parsed

        try:
            parsed = json.loads(candidate)
        except json.JSONDecodeError as exc:
            snippet = candidate[max(0, exc.pos - 80) : exc.pos + 80].replace("\n", "\\n")
            logger.warning(
                "Potongan JSON gagal parse di sekitar char %d: %s",
                exc.pos,
                snippet,
            )
            raise ValueError(f"Gagal mem-parsing JSON dari Gemini Web: {exc}") from exc

        if not isinstance(parsed, dict):
            raise ValueError("JSON dari Gemini Web harus berupa objek (dictionary).")
        return parsed

    async def _save_debug_screenshot_if_enabled(self) -> None:
        """Simpan screenshot diagnostik hanya jika DEBUG_GEMINI_SCREENSHOT=true di direktori privat (0600)."""
        if self.page is None or self.page.is_closed():
            return
        debug_enabled = os.getenv("DEBUG_GEMINI_SCREENSHOT", "false").strip().lower() in {
            "1",
            "true",
            "yes",
        }
        if not debug_enabled:
            return
        debug_dir = Path(os.getenv("OMR_BASE_DIR", "/opt/omr-backend")) / "storage" / "debug"
        debug_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(debug_dir, 0o700)
        except OSError:
            pass
        shot_path = debug_dir / "gemini_timeout.png"
        await self.page.screenshot(path=str(shot_path))
        try:
            os.chmod(shot_path, 0o600)
        except OSError:
            pass

    async def _execute_single_scan(
        self,
        image_path: str,
        enforced_prompt: str,
        timeout_seconds: float,
        first_json_timeout_seconds: float | None = None,
    ) -> dict[str, Any]:
        prev_selector, prev_count = await self._get_response_elements()
        await self._upload_image(image_path)
        raw_response = await self._send_prompt_and_wait(
            enforced_prompt,
            prev_selector=prev_selector,
            prev_count=prev_count,
            timeout_seconds=timeout_seconds,
            first_json_timeout_seconds=first_json_timeout_seconds,
        )
        return self._extract_json_dict(raw_response)

    async def scan_image(
        self,
        image_path: str,
        prompt: str,
        scan_type: ScanType = "student",
        session_key: str | None = None,
    ) -> dict[str, Any]:
        """Pindai gambar via Gemini Web dengan antrean lock terbatas, isolasi sesi per ujian, dan retry di Medium."""
        if self.page is None or self.page.is_closed():
            self.is_logged_in = False
            self.active_session_key = None
            raise RuntimeError("Browser Gemini Web belum aktif atau telah tertutup.")

        enforced_prompt = prompt.strip()
        if "JSON mentah" not in enforced_prompt:
            enforced_prompt = (
                f"{enforced_prompt}\n\n"
                "ATURAN OUTPUT WAJIB: Kembalikan HANYA JSON mentah yang valid sesuai skema, "
                "tanpa blok markdown ```json dan tanpa teks tambahan apa pun."
            )

        if self._waiting_count >= self.max_queue_waiters:
            raise TimeoutError(
                "Antrean browser Gemini Web sedang penuh; beralih ke model cadangan."
            )

        self._waiting_count += 1
        acquired = False
        try:
            try:
                await asyncio.wait_for(
                    self.lock.acquire(),
                    timeout=self.queue_timeout_seconds,
                )
                acquired = True
            except asyncio.TimeoutError as exc:
                raise TimeoutError(
                    f"Antrean browser Gemini Web sibuk lebih dari {int(self.queue_timeout_seconds)} detik."
                ) from exc
        finally:
            self._waiting_count = max(0, self._waiting_count - 1)

        try:
            try:
                if self.page is None or self.page.is_closed():
                    self.is_logged_in = False
                    self.active_session_key = None
                    raise RuntimeError("Browser Gemini Web belum aktif atau telah tertutup.")

                current_url = (self.page.url or "").lower()
                session_changed = (
                    session_key is not None
                    and session_key != self.active_session_key
                )
                needs_fresh_chat = (
                    scan_type == "answer_key"
                    or self.force_new_chat
                    or self.student_scan_count >= self.max_scans_per_session
                    or session_changed
                    or "gemini.google.com" not in current_url
                )

                if needs_fresh_chat:
                    await self._start_fresh_chat(thinking_mode=self.thinking_mode)
                    self.active_session_key = (
                        session_key if scan_type == "student" else None
                    )
                else:
                    logged_in = await self._check_logged_in(navigate_if_blank=False)
                    if not logged_in:
                        raise RuntimeError(
                            "Sesi akun Google terputus (logout) — silakan login ulang via VNC"
                        )

                result: dict[str, Any] | None = None
                last_attempt_error: Exception | None = None

                for attempt in range(1, self.max_attempts + 1):
                    is_medium_active = self.active_thinking_mode.strip().lower() == "medium"
                    attempt_timeout = (
                        self.medium_timeout_seconds
                        if is_medium_active
                        else self.response_timeout_seconds
                    )
                    attempt_first_json_timeout = (
                        self.medium_first_json_timeout_seconds
                        if is_medium_active
                        else None
                    )

                    if attempt > 1:
                        logger.warning(
                            "Percobaan #%d di mode '%s' gagal (%s) — menghentikan respons dan mencoba percobaan #%d/%d.",
                            attempt - 1,
                            self.active_thinking_mode,
                            last_attempt_error,
                            attempt,
                            self.max_attempts,
                        )
                        await self._stop_generation()
                        # Hanya pakai retry 'Edit perintah' pada chat baru (student_scan_count == 0)
                        # agar 0% risiko terbaca ulang JSON siswa sebelumnya di thread yang sama.
                        if self.student_scan_count == 0:
                            try:
                                edited_result = await self._try_retry_via_edit_prompt(
                                    timeout_seconds=attempt_timeout,
                                    first_json_timeout_seconds=attempt_first_json_timeout,
                                )
                                if edited_result is not None:
                                    result = edited_result
                                    break
                            except (TimeoutError, ValueError) as exc:
                                last_attempt_error = exc
                                if not self.is_logged_in or attempt >= self.max_attempts:
                                    raise
                                continue

                        await self._start_fresh_chat(thinking_mode=self.thinking_mode)
                        self.active_session_key = (
                            session_key if scan_type == "student" else None
                        )

                    try:
                        result = await self._execute_single_scan(
                            image_path=image_path,
                            enforced_prompt=enforced_prompt,
                            timeout_seconds=attempt_timeout,
                            first_json_timeout_seconds=attempt_first_json_timeout,
                        )
                        break
                    except (TimeoutError, ValueError) as exc:
                        last_attempt_error = exc
                        if not self.is_logged_in or attempt >= self.max_attempts:
                            raise

                if result is None:
                    raise last_attempt_error or RuntimeError(
                        "Gagal mendapatkan hasil pemindaian dari Gemini Web."
                    )

                if scan_type == "student":
                    self.student_scan_count += 1
                    self.active_session_key = session_key
                self.is_logged_in = True
                self.fallback_alert_sent = False
                return result
            except Exception:
                # Reset chat pada scan berikutnya agar tidak menyisakan state/gambar menggantung
                self.force_new_chat = True
                self.active_session_key = None
                raise
            finally:
                if scan_type == "answer_key":
                    self.force_new_chat = True
                    self.student_scan_count = 0
                    self.active_session_key = None
        finally:
            if acquired:
                self.lock.release()
