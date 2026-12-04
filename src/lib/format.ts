export function formatScore(score: number): string {
  return Number.isInteger(score) ? String(score) : score.toFixed(1);
}

const SQLITE_NAIVE_TS_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export function formatDateTime(value: string): string {
  const trimmed = value.trim();
  const normalized = SQLITE_NAIVE_TS_RE.test(trimmed)
    ? `${trimmed.replace(" ", "T")}+07:00`
    : trimmed;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const SAFE_DATA_IMAGE_RE =
  /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;

export function toImageSrc(base64: string): string {
  const trimmed = base64.trim();
  if (!trimmed) {
    return "";
  }
  if (trimmed.startsWith("data:")) {
    return SAFE_DATA_IMAGE_RE.test(trimmed) ? trimmed : "";
  }
  const clean = trimmed.replace(/\s+/g, "");
  return /^[A-Za-z0-9+/=]+$/.test(clean)
    ? `data:image/jpeg;base64,${clean}`
    : "";
}
