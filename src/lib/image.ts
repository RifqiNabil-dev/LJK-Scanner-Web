const MAX_DIMENSION = 2400;
const JPEG_QUALITY = 0.92;
// Jangan kompres ulang foto yang sudah masuk rentang normal iPhone (hingga 24 MP / 12 MB)
const PASSTHROUGH_MAX_BYTES = 12 * 1024 * 1024;
const PASSTHROUGH_MAX_PIXELS = 26_000_000;

interface DecodedSource {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
  cleanup: () => void;
}

async function decodeImage(file: File): Promise<DecodedSource | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, width, height) => ctx.drawImage(bitmap, 0, 0, width, height),
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback ke elemen Image jika createImageBitmap gagal pada format tertentu
    }
  }

  return new Promise<DecodedSource | null>((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth,
        height: img.naturalHeight,
        draw: (ctx, width, height) => ctx.drawImage(img, 0, 0, width, height),
        cleanup: () => URL.revokeObjectURL(url),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

function toJpegFilename(originalName: string): string {
  const base = originalName.replace(/\.[^/.]+$/, "").trim() || "ljk-scan";
  return `${base}.jpg`;
}

/**
 * Membiarkan foto ukuran normal (mis. iPhone 11 12 MP / 24 MP <= 12 MB) terkirim asli tanpa kompresi ulang
 * demi menjaga ketajaman maksimal untuk OMR. Hanya mengecilkan foto beresolusi/ukuran sangat besar
 * (mis. Android 50-200 MP atau > 12 MB) ke 2400px kualitas 92%.
 */
export async function optimizeScanImage(file: File): Promise<File> {
  const decoded = await decodeImage(file);
  if (!decoded) {
    return file;
  }

  try {
    const totalPixels = decoded.width * decoded.height;
    if (file.size <= PASSTHROUGH_MAX_BYTES && totalPixels <= PASSTHROUGH_MAX_PIXELS) {
      return file;
    }

    const longestSide = Math.max(decoded.width, decoded.height);
    const scale = longestSide > MAX_DIMENSION ? MAX_DIMENSION / longestSide : 1;
    const targetWidth = Math.max(1, Math.round(decoded.width * scale));
    const targetHeight = Math.max(1, Math.round(decoded.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) {
      return file;
    }

    decoded.draw(ctx, targetWidth, targetHeight);

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY);
    });

    canvas.width = 0;
    canvas.height = 0;

    if (!blob || blob.size >= file.size) {
      return file;
    }

    return new File([blob], toJpegFilename(file.name), {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  } finally {
    decoded.cleanup();
  }
}
