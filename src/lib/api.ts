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
  LiveSyncEvent,
  ScanResult,
  ScannerEngine,
  ScannerStatus,
  Workspace,
} from "@/types/omr";

const TEACHER_SCOPED_PREFIXES = ["/exams", "/scan", "/scan-ai", "/results", "/ai", "/live"];

function isTeacherScoped(path: string): boolean {
  return TEACHER_SCOPED_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`)
  );
}

const DEFAULT_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 5_000;
const SCAN_TIMEOUT_MS = 60_000;
const AI_TIMEOUT_MS = 240_000;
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

export function isServerOfflineError(error: unknown): boolean {
  return isApiError(error) && error.isUnreachable;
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
  method?: "GET" | "POST" | "DELETE";
  body?: BodyInit;
  headers?: HeadersInit;
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function requestJsonWithHeaders<T>(
  path: string,
  options: RequestOptions = {}
): Promise<{ data: T; headers: Headers }> {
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
      ? "Server pemindai sedang offline (kemungkinan gangguan listrik atau jaringan di server). Silakan coba beberapa saat lagi."
      : serverDetail ?? `Permintaan gagal diproses (kode ${response.status}).`;

    throw new ApiError(message, {
      code: "HTTP_ERROR",
      status: response.status,
      details: parsedBody,
      isUnreachable,
    });
  }

  return { data: parsedBody as T, headers: response.headers };
}

async function requestJson<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { data } = await requestJsonWithHeaders<T>(path, options);
  return data;
}

function mergeScannerMeta<T extends { engine_used?: ScannerEngine; is_fallback?: boolean }>(
  data: T,
  headers: Headers
): T {
  const headerEngine = headers.get("X-Scanner-Engine")?.trim();
  const headerFallback = headers.get("X-Scanner-Fallback")?.trim().toLowerCase();

  const engineUsed: ScannerEngine | undefined =
    data.engine_used ??
    (headerEngine === "gemini_web" || headerEngine === "ai_studio"
      ? headerEngine
      : undefined);

  const isFallback: boolean | undefined =
    typeof data.is_fallback === "boolean"
      ? data.is_fallback
      : headerFallback === "true"
        ? true
        : headerFallback === "false"
          ? false
          : undefined;

  return {
    ...data,
    ...(engineUsed !== undefined ? { engine_used: engineUsed } : {}),
    ...(isFallback !== undefined ? { is_fallback: isFallback } : {}),
  };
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
  registrationPin?: string,
  signal?: AbortSignal
): Promise<Workspace> {
  const trimmedName = teacherName.trim();
  const trimmedPin = registrationPin?.trim() ?? "";
  const raw = await requestJson<RawWorkspace>("/workspaces", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      teacher_name: trimmedName,
      ...(trimmedPin ? { registration_pin: trimmedPin } : {}),
    }),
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

export async function getScannerStatus(
  signal?: AbortSignal
): Promise<ScannerStatus> {
  return requestJson<ScannerStatus>("/api/scanner/status", {
    method: "GET",
    signal,
    timeoutMs: STATUS_TIMEOUT_MS,
  });
}

export async function extractAnswerKeyFromPhoto(
  file: File,
  signal?: AbortSignal
): Promise<ExtractedKeyResponse> {
  const formData = new FormData();
  formData.append("file", file);

  const { data, headers } = await requestJsonWithHeaders<ExtractedKeyResponse>(
    "/ai/extract-key",
    {
      method: "POST",
      body: formData,
      signal,
      timeoutMs: AI_TIMEOUT_MS,
    }
  );
  return mergeScannerMeta(data, headers);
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

  const { data, headers } = await requestJsonWithHeaders<AiScanDraft>(
    `/scan-ai/${encodeURIComponent(String(examId))}`,
    {
      method: "POST",
      body: formData,
      signal,
      timeoutMs: AI_TIMEOUT_MS,
    }
  );
  return mergeScannerMeta(data, headers);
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

export async function deleteExamResult(
  examId: ExamId,
  resultId: string | number,
  signal?: AbortSignal
): Promise<void> {
  await requestJson<{ deleted: boolean }>(
    `/results/${encodeURIComponent(String(examId))}/${encodeURIComponent(String(resultId))}`,
    {
      method: "DELETE",
      signal,
    }
  );
}

export async function discardLiveDraft(
  examId: ExamId,
  draftId?: string
): Promise<void> {
  try {
    await requestJson<{ cleared: boolean }>(
      `/live/draft/${encodeURIComponent(String(examId))}/discard`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftId ? { draft_id: draftId } : {}),
        timeoutMs: 8_000,
      }
    );
  } catch {
    // Abaikan error jaringan saat membatalkan draf agar UX tetap responsif
  }
}

export interface LiveSyncCallbacks {
  onEvent: (event: LiveSyncEvent) => void;
  onStatusChange?: (connected: boolean) => void;
}

export function subscribeLiveScanEvents(
  examId: ExamId,
  callbacks: LiveSyncCallbacks
): () => void {
  const baseUrl = getApiBaseUrl();
  const teacherCode = getTeacherCode();
  if (!baseUrl || !teacherCode) {
    callbacks.onStatusChange?.(false);
    return () => {};
  }

  let closed = false;
  let retryDelayMs = 2_000;
  let retryTimer: number | null = null;
  let activeController: AbortController | null = null;

  const url = `${baseUrl}/live/events/${encodeURIComponent(String(examId))}`;

  const scheduleReconnect = () => {
    if (closed) {
      return;
    }
    const wait = retryDelayMs;
    retryDelayMs = Math.min(retryDelayMs * 2, 10_000);
    retryTimer = window.setTimeout(() => {
      retryTimer = null;
      void connect();
    }, wait);
  };

  const connect = async () => {
    if (closed) {
      return;
    }

    const controller = new AbortController();
    activeController = controller;

    try {
      const response = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "X-Teacher-Code": teacherCode,
        },
        cache: "no-store",
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        callbacks.onStatusChange?.(false);
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          return;
        }
        scheduleReconnect();
        return;
      }

      retryDelayMs = 2_000;
      callbacks.onStatusChange?.(true);

      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";

      while (!closed) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");

        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);

          const dataLines = frame
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trimStart());

          if (dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join("\n")) as LiveSyncEvent;
              callbacks.onEvent(parsed);
            } catch {
              // Abaikan frame non-JSON
            }
          }

          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      if (closed || controller.signal.aborted) {
        return;
      }
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
      if (!closed) {
        callbacks.onStatusChange?.(false);
        scheduleReconnect();
      }
    }
  };

  const handleVisibility = () => {
    if (
      !closed &&
      document.visibilityState === "visible" &&
      activeController === null
    ) {
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
        retryTimer = null;
      }
      retryDelayMs = 2_000;
      void connect();
    }
  };

  document.addEventListener("visibilitychange", handleVisibility);
  void connect();

  return () => {
    closed = true;
    document.removeEventListener("visibilitychange", handleVisibility);
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    activeController?.abort();
    activeController = null;
    callbacks.onStatusChange?.(false);
  };
}
