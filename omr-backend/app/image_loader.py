import io
import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError
import pillow_heif

# Daftarkan opener HEIF agar Pillow bisa membuka foto .HEIC langsung
pillow_heif.register_heif_opener()

# Batasi resolusi maksimal untuk mencegah decompression bomb (50 MP)
Image.MAX_IMAGE_PIXELS = 50_000_000
ALLOWED_FORMATS = {"JPEG", "PNG", "HEIF", "HEIC", "WEBP"}
MAX_DIMENSION = 2400


def load_image_from_bytes(file_bytes: bytes) -> np.ndarray:
    try:
        with Image.open(io.BytesIO(file_bytes)) as img:
            if img.format not in ALLOWED_FORMATS:
                raise ValueError(
                    "Format file tidak didukung. Unggah foto JPG, PNG, HEIC, atau WEBP."
                )
            # Terapkan rotasi otomatis sesuai tag EXIF kamera HP
            pil_image = ImageOps.exif_transpose(img)
            # Kecilkan dimensi ekstrem agar beban memori & CPU AKAZE tetap aman di LXC
            pil_image.thumbnail((MAX_DIMENSION, MAX_DIMENSION), Image.Resampling.LANCZOS)
            pil_image = pil_image.convert("RGB")
            open_cv_image = np.array(pil_image)
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError) as exc:
        raise ValueError(
            "Berkas bukan gambar yang valid atau resolusi gambar terlalu besar."
        ) from exc

    # Konversi RGB (Pillow) ke BGR (OpenCV)
    return cv2.cvtColor(open_cv_image, cv2.COLOR_RGB2BGR)
