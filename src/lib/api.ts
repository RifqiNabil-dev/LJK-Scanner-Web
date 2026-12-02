import { getTeacherCode } from "@/lib/workspace";
import type {
  AiScanDraft,
  ConfirmAiResultPayload,
  ConfirmedAiResult,
  CreateExamPayload,
  Exam,
  ExamId,
  ExamResultSummary,
  ExtractedKeyResponse,
  ScanResult,
  Workspace,
} from "@/types/omr";

const TEACHER_SCOPED_PREFIXES = ["/exams", "/scan", "/scan-ai", "/results", "/ai"];

function isTeacherScoped(path: string): boolean {
  return TEACHER_SCOPED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
}

const DEFAULT_TIMEOUT_MS = 15_000;
const SCAN_TIMEOUT_MS = 60_000;
const AI_TIMEOUT_MS = 90_000;
const UNREACHABLE_HTTP_STATUSES = new Set([502, 503, 504, 521, 522, 523, 524]);

export type ApiErrorCode =
  | "CONFIG_ERROR"
  | "NETWORK_ERROR"
  | "TIMEOUT_ERROR"
  | "HTTP_ERROR"
  | "PARSE_ERROR";

export interface ApiErrorOptions {
  code: ApiErrorCode;
  status?: number;
  details?: unknown;
  isUnreachable?: boolean;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number | undefined;
  readonly details: unknown;
  readonly isUnreachable: boolean;

  constructor(message: string, options: ApiErrorOptions) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ApiError";
    this.code = options.code;
    this.status = options.status;
    this.details = options.details;
    this.isUnreachable = options.isUnreachable ?? false;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function getApiBaseUrl(): string {
  const raw = import.meta.env.VITE_API_BASE_URL?.trim() ?? "";
  return raw.replace(/\/+$/, "");
}

function requireApiBaseUrl(): string {
  const baseUrl = getApiBaseUrl();
  if (!baseUrl) {
    throw new ApiError(
      "Konfigurasi layanan belum lengkap. Hubungi administrator.",
      {
        code: "CONFIG_ERROR",
        isUnreachable: true,
      }
    );
  }
  return baseUrl;
}

function extractErrorMessage(payload: unknown): string | null {
  if (typeof payload === "string" && payload.trim()) {
    return payload.trim();
  }
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const candidate = record.detail ?? record.message ?? record.error;
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

interface RequestOptions {
  method?: "GET" | "POST";
  body?: BodyInit;
  headers?: HeadersInit;
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const baseUrl = requireApiBaseUrl();
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${baseUrl}${normalizedPath}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;

  const timeoutId = globalThis.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const handleCallerAbort = () => {
    controller.abort();
  };

  if (options.signal) {
    if (options.signal.aborted) {
      globalThis.clearTimeout(timeoutId);
      throw options.signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
    }
    options.signal.addEventListener("abort", handleCallerAbort, { once: true });
  }

  const headers = new Headers(options.headers);
  if (isTeacherScoped(normalizedPath)) {
    const teacherCode = getTeacherCode();
    if (teacherCode) {
      headers.set("X-Teacher-Code", teacherCode);
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? "GET",
      body: options.body,
      headers,
      signal: controller.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }

    if (timedOut) {
      throw new ApiError(
        "Koneksi ke server melewati batas waktu. Periksa koneksi internet Anda lalu coba lagi.",
        {
          code: "TIMEOUT_ERROR",
          isUnreachable: true,
          cause: error,
        }
      );
    }

    throw new ApiError(
      "Tidak dapat terhubung ke server. Periksa koneksi internet Anda lalu coba lagi.",
      {
        code: "NETWORK_ERROR",
        isUnreachable: true,
        cause: error,
      }
    );
  } finally {
    globalThis.clearTimeout(timeoutId);
    options.signal?.removeEventListener("abort", handleCallerAbort);
  }

  const rawText = await response.text();
  let parsedBody: unknown = null;

  if (rawText) {
    try {
      parsedBody = JSON.parse(rawText) as unknown;
    } catch (error) {
      if (response.ok) {
        throw new ApiError(
          "Respons server tidak valid. Coba beberapa saat lagi.",
          {
            code: "PARSE_ERROR",
            status: response.status,
            details: rawText,
            cause: error,
          }
        );
      }
      parsedBody = rawText;
    }
  }

  if (!response.ok) {
    const isUnreachable = UNREACHABLE_HTTP_STATUSES.has(response.status);
    const serverDetail = extractErrorMessage(parsedBody);
    const message = isUnreachable
      ? "Server sedang tidak tersedia. Coba beberapa saat lagi."
      : serverDetail ?? `Permintaan gagal diproses (kode ${response.status}).`;

    throw new ApiError(message, {
      code: "HTTP_ERROR",
      status: response.status,
      details: parsedBody,
      isUnreachable,
    });
  }

  return parsedBody as T;
}

interface RawWorkspace {
  code?: unknown;
  name?: unknown;
  teacher_name?: unknown;
}

function normalizeWorkspace(raw: RawWorkspace, fallbackName: string): Workspace {
  if (typeof raw?.code !== "string" || !raw.code.trim()) {
    throw new ApiError("Respons server tidak berisi kode ruang kerja yang valid.", {
      code: "PARSE_ERROR",
      details: raw,
    });
  }
  const name = [raw.name, raw.teacher_name].find(
    (value): value is string => typeof value === "string" && value.trim() !== ""
  );
  return { code: raw.code.trim(), name: name?.trim() ?? fallbackName };
}

export async function createWorkspace(
  teacherName: string,
  signal?: AbortSignal
): Promise<Workspace> {
  const trimmedName = teacherName.trim();
  const raw = await requestJson<RawWorkspace>("/workspaces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ teacher_name: trimmedName }),
    signal,
  });
  return normalizeWorkspace(raw, trimmedName);
}

export async function verifyWorkspace(
  code: string,
  signal?: AbortSignal
): Promise<Workspace> {
  const trimmedCode = code.trim();
  const raw = await requestJson<RawWorkspace>(
    `/workspaces/${encodeURIComponent(trimmedCode)}`,
    { method: "GET", signal }
  );
  return normalizeWorkspace({ code: trimmedCode, ...raw }, "");
}

export async function getExams(signal?: AbortSignal): Promise<Exam[]> {
  return requestJson<Exam[]>("/exams", { method: "GET", signal });
}

export async function createExam(
  payload: CreateExamPayload,
  signal?: AbortSignal
): Promise<Exam> {
  return requestJson<Exam>("/exams", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal,
  });
}

export async function scanSheet(
  examId: ExamId,
  studentIdentifier: string,
  file: File,
  signal?: AbortSignal
): Promise<ScanResult> {
  const formData = new FormData();
  formData.append("student_identifier", studentIdentifier);
  formData.append("file", file);

  return requestJson<ScanResult>(`/scan/${encodeURIComponent(String(examId))}`, {
    method: "POST",
    body: formData,
    signal,
    timeoutMs: SCAN_TIMEOUT_MS,
  });
}

export async function extractAnswerKeyFromPhoto(
  file: File,
  signal?: AbortSignal
): Promise<ExtractedKeyResponse> {
  const formData = new FormData();
  formData.append("file", file);

  return requestJson<ExtractedKeyResponse>("/ai/extract-key", {
    method: "POST",
    body: formData,
    signal,
    timeoutMs: AI_TIMEOUT_MS,
  });
}

export async function scanAiSheet(
  examId: ExamId,
  studentIdentifier: string,
  file: File,
  signal?: AbortSignal
): Promise<AiScanDraft> {
  const formData = new FormData();
  formData.append("student_identifier", studentIdentifier);
  formData.append("file", file);

  return requestJson<AiScanDraft>(
    `/scan-ai/${encodeURIComponent(String(examId))}`,
    {
      method: "POST",
      body: formData,
      signal,
      timeoutMs: AI_TIMEOUT_MS,
    }
  );
}

export async function confirmAiResult(
  examId: ExamId,
  payload: ConfirmAiResultPayload,
  signal?: AbortSignal
): Promise<ConfirmedAiResult> {
  return requestJson<ConfirmedAiResult>(
    `/results/${encodeURIComponent(String(examId))}/confirm`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal,
    }
  );
}

export async function getExamResults(
  examId: ExamId,
  signal?: AbortSignal
): Promise<ExamResultSummary[]> {
  return requestJson<ExamResultSummary[]>(
    `/results/${encodeURIComponent(String(examId))}`,
    {
      method: "GET",
      signal,
    }
  );
}
