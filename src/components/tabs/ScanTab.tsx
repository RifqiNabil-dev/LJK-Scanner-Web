import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AlertTriangle, Camera, Loader2, Maximize2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { ScannerStatusBanners } from "@/components/ScannerStatusBanners";
import { AiScanReview } from "@/components/tabs/AiScanReview";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ScannerStatusController } from "@/hooks/useScannerStatus";
import {
  confirmAiResult,
  discardLiveDraft,
  isApiError,
  isServerOfflineError,
  scanAiSheet,
  scanSheet,
  subscribeLiveScanEvents,
} from "@/lib/api";
import { formatScore, toImageSrc } from "@/lib/format";
import { optimizeScanImage } from "@/lib/image";
import type { AiGradedItem, AiScanDraft, Exam, ScanResult } from "@/types/omr";

interface ScanTabProps {
  activeExam: Exam | null;
  scanner: ScannerStatusController;
  onReconnect?: () => void;
  onSwitchToCreate: () => void;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const PRESS =
  "transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]";

export function ScanTab({
  activeExam,
  scanner,
  onReconnect,
  onSwitchToCreate,
}: ScanTabProps) {
  const reduceMotion = useReducedMotion();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [studentIdentifier, setStudentIdentifier] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [isSavingAi, setIsSavingAi] = useState(false);
  const [omrResult, setOmrResult] = useState<ScanResult | null>(null);
  const [aiDraft, setAiDraft] = useState<AiScanDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);
  const [previewItem, setPreviewItem] = useState<AiGradedItem | null>(null);
  const [isLiveSynced, setIsLiveSynced] = useState(false);

  const currentDraftIdRef = useRef<string | null>(null);
  const lastClearedDraftIdRef = useRef<string | null>(null);
  const isLocalScanningRef = useRef(false);
  const isLocalSavingRef = useRef(false);

  const isAiExam = activeExam?.exam_type === "ai_vision";
  const activeExamId = activeExam?.id ?? null;

  const checkScannerStatus = scanner.checkStatus;
  const reportScanResult = scanner.reportScanResult;

  useEffect(() => {
    void checkScannerStatus();
  }, [activeExamId, checkScannerStatus]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (activeExamId === null) {
      setIsLiveSynced(false);
      return;
    }

    return subscribeLiveScanEvents(activeExamId, {
      onStatusChange: setIsLiveSynced,
      onEvent: (event) => {
        if (event.type === "connected") {
          return;
        }

        if (event.type === "snapshot" || event.type === "scan_updated") {
          if (isLocalScanningRef.current) {
            return;
          }
          if (currentDraftIdRef.current === event.draft_id) {
            return;
          }

          currentDraftIdRef.current = event.draft_id;
          setError(null);
          setIsPreviewOpen(false);
          setPreviewItem(null);

          if (event.kind === "ai_draft") {
            setAiDraft(event.payload);
            setOmrResult(null);
            reportScanResult(event.payload, "Lembar jawaban yang masuk");
            if (event.type === "scan_updated") {
              toast.info(
                `Hasil scan baru masuk (${event.payload.student_identifier || "Tanpa Nama"})`
              );
            }
          } else {
            setOmrResult(event.payload);
            setAiDraft(null);
            if (event.type === "scan_updated") {
              toast.info(
                `Hasil LJK ${event.payload.student_identifier} masuk dari perangkat lain`
              );
            }
          }
          return;
        }

        if (event.type === "draft_cleared") {
          if (
            isLocalSavingRef.current ||
            (event.draft_id && lastClearedDraftIdRef.current === event.draft_id)
          ) {
            return;
          }
          if (
            currentDraftIdRef.current === null ||
            (event.draft_id && currentDraftIdRef.current !== event.draft_id)
          ) {
            return;
          }

          currentDraftIdRef.current = null;
          setAiDraft(null);
          setStudentIdentifier("");
          setIsPreviewOpen(false);
          setPreviewItem(null);
          setError(null);

          if (event.reason === "saved") {
            const label = event.student_identifier
              ? `Nilai ${event.student_identifier}`
              : "Nilai";
            toast.info(`${label} sudah disimpan dari perangkat lain`);
          } else {
            toast.info("Draf scan dibatalkan dari perangkat lain");
          }
        }
      },
    });
  }, [activeExamId, reportScanResult]);

  const handleOpenCamera = () => {
    if (scanner.isOffline) {
      return;
    }
    if (isAiExam && scanner.isFallback && !scanner.fallbackConsentAccepted) {
      scanner.reopenFallbackDialog();
      return;
    }
    if (!isAiExam && !studentIdentifier.trim()) {
      setError("Isi nama atau nomor absen siswa sebelum memotret LJK.");
      nameInputRef.current?.focus();
      return;
    }
    setError(null);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !activeExam) {
      return;
    }

    if (file.type && !file.type.startsWith("image/")) {
      setError("Format file tidak didukung. Pilih foto gambar (JPG, PNG, HEIC, atau WEBP).");
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    isLocalScanningRef.current = true;
    setIsScanning(true);
    setError(null);
    try {
      const preparedFile = await optimizeScanImage(file);
      if (controller.signal.aborted) {
        return;
      }

      if (preparedFile.size > MAX_UPLOAD_BYTES) {
        setError("Ukuran foto melebihi batas maksimal 15 MB.");
        return;
      }

      if (isAiExam) {
        const draft = await scanAiSheet(
          activeExam.id,
          studentIdentifier.trim(),
          preparedFile,
          controller.signal
        );
        if (controller.signal.aborted) {
          return;
        }
        currentDraftIdRef.current = draft.draft_id ?? null;
        setAiDraft(draft);
        setOmrResult(null);
        setIsPreviewOpen(false);
        setPreviewItem(null);
        scanner.reportScanResult(draft, "Lembar jawaban ini");
        toast.success("Koreksi otomatis selesai — silakan tinjau nilai sebelum disimpan");
      } else {
        const data = await scanSheet(
          activeExam.id,
          studentIdentifier.trim(),
          preparedFile,
          controller.signal
        );
        if (controller.signal.aborted) {
          return;
        }
        currentDraftIdRef.current = data.draft_id ?? null;
        setOmrResult(data);
        setAiDraft(null);
        setIsPreviewOpen(false);
        setPreviewItem(null);
        setStudentIdentifier("");
        toast.success(`LJK ${data.student_identifier} berhasil dikoreksi`);
      }
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      if (isServerOfflineError(err)) {
        scanner.reportServerOffline();
        setError(
          "Server pemindai sedang offline (kemungkinan gangguan listrik atau jaringan di server). Silakan coba beberapa saat lagi."
        );
        toast.error("Server pemindai sedang offline");
      } else {
        const message = isApiError(err) ? err.message : "Gagal mengirim foto lembar jawaban.";
        setError(message);
        toast.error("Koreksi gagal");
      }
    } finally {
      if (abortRef.current === controller) {
        isLocalScanningRef.current = false;
        setIsScanning(false);
      }
    }
  };

  const handleConfirmAiSave = async (
    finalStudentIdentifier: string,
    finalItems: AiGradedItem[]
  ) => {
    if (!activeExam) {
      return;
    }
    const activeDraftId = aiDraft?.draft_id;
    isLocalSavingRef.current = true;
    setIsSavingAi(true);
    setError(null);
    try {
      const saved = await confirmAiResult(activeExam.id, {
        student_identifier: finalStudentIdentifier,
        items: finalItems,
        draft_id: activeDraftId,
      });
      if (activeDraftId) {
        lastClearedDraftIdRef.current = activeDraftId;
      }
      currentDraftIdRef.current = null;
      toast.success(
        `Nilai ${saved.student_identifier} (${formatScore(saved.score)}) tersimpan ke Rekap`
      );
      setAiDraft(null);
      setStudentIdentifier("");
      setIsPreviewOpen(false);
      setPreviewItem(null);
    } catch (err) {
      if (isApiError(err) && err.status === 409) {
        currentDraftIdRef.current = null;
        setAiDraft(null);
        setStudentIdentifier("");
        setIsPreviewOpen(false);
        setPreviewItem(null);
        toast.info(err.message);
        return;
      }
      const message = isApiError(err) ? err.message : "Gagal menyimpan nilai ke rekap.";
      setError(message);
      toast.error("Gagal menyimpan nilai");
    } finally {
      isLocalSavingRef.current = false;
      setIsSavingAi(false);
    }
  };

  const handleDiscardAiDraft = () => {
    const activeDraftId = aiDraft?.draft_id;
    if (activeDraftId) {
      lastClearedDraftIdRef.current = activeDraftId;
    }
    currentDraftIdRef.current = null;
    setAiDraft(null);
    setPreviewItem(null);
    setIsPreviewOpen(false);
    setError(null);
    if (activeExam) {
      void discardLiveDraft(activeExam.id, activeDraftId);
    }
  };

  if (!activeExam) {
    return (
      <div className="space-y-4">
        <ScannerStatusBanners
          scanner={scanner}
          showFallbackWarning={false}
          onRetryReconnect={onReconnect}
        />
        <Card className="border border-border bg-card ring-0">
          <CardHeader>
            <CardTitle className="text-base font-semibold">Scan LJK</CardTitle>
            <CardDescription>
              Pilih sesi ujian di bagian atas atau buat sesi baru sebelum memindai LJK.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              type="button"
              variant="outline"
              className={`h-10 border-border bg-card text-foreground hover:bg-secondary ${PRESS}`}
              onClick={onSwitchToCreate}
            >
              Buat ujian baru
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const activePreviewBase64 = aiDraft?.preview_image_base64 ?? omrResult?.preview_image_base64 ?? "";
  const activePreviewSrc = activePreviewBase64 ? toImageSrc(activePreviewBase64) : "";
  const activePreviewTitle = aiDraft?.student_identifier ?? omrResult?.student_identifier ?? "Siswa";

  return (
    <div className="space-y-4 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:pb-0">
      <ScannerStatusBanners
        scanner={scanner}
        showFallbackWarning={isAiExam}
        onRetryReconnect={onReconnect}
      />

      <Card className="border border-border bg-card ring-0">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base font-semibold text-foreground">
                {activeExam.title}
              </CardTitle>
              <CardDescription>Kelas {activeExam.class_name}</CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {isLiveSynced ? (
                <Badge
                  variant="outline"
                  className="border-border bg-background text-muted-foreground"
                  title="Hasil scan akan otomatis tampil di perangkat lain dengan kode guru yang sama"
                >
                  <span
                    className="size-1.5 rounded-full bg-status-ok"
                    aria-hidden="true"
                  />
                  Sinkron aktif
                </Badge>
              ) : null}
              {isAiExam ? (
                <Badge
                  variant="outline"
                  className="border-brand-accent/50 bg-brand-accent/10 text-foreground"
                >
                  <Sparkles className="size-3 text-brand-accent" aria-hidden="true" />
                  Mode Auto Asesmen
                </Badge>
              ) : null}
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-1.5">
          <Label htmlFor="student-identifier">
            {isAiExam
              ? "Nama / No. absen siswa (opsional — Auto baca dari kertas)"
              : "Nama / No. absen siswa"}
          </Label>
          <Input
            id="student-identifier"
            ref={nameInputRef}
            value={studentIdentifier}
            onChange={(event) => {
              setStudentIdentifier(event.target.value);
              if (error) {
                setError(null);
              }
            }}
            placeholder={
              isAiExam
                ? "Kosongkan untuk deteksi otomatis atau ketik manual"
                : "Contoh: 12 - Budi Santoso"
            }
            autoComplete="off"
            enterKeyHint="done"
            maxLength={120}
            disabled={isScanning || isSavingAi}
            aria-invalid={!isAiExam && error !== null && !studentIdentifier.trim()}
            className="h-12 border-border bg-card text-foreground placeholder:text-text-tertiary"
          />
        </CardContent>
      </Card>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-status-bad/30 bg-status-bad-bg p-3 text-sm text-status-bad"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-status-bad" aria-hidden="true" />
          <p>{error}</p>
        </div>
      ) : null}

      <AnimatePresence mode="wait" initial={false}>
        {isScanning ? (
          <motion.div
            key="loading"
            initial={reduceMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: EASE_OUT }}
            role="status"
            aria-live="polite"
            className="flex items-center gap-3 rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground"
          >
            <Loader2 className="size-5 animate-spin text-brand-accent" aria-hidden="true" />
            {isAiExam
              ? "Model sedang membaca tulisan tangan dan mengoreksi jawaban..."
              : "Mengirim dan mengoreksi foto LJK..."}
          </motion.div>
        ) : aiDraft ? (
          <motion.div
            key={aiDraft.draft_id ?? "ai-draft"}
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
          >
            <AiScanReview
              draft={aiDraft}
              isSaving={isSavingAi}
              onOpenPreview={(item) => {
                setPreviewItem(item ?? null);
                setIsPreviewOpen(true);
              }}
              onDiscard={handleDiscardAiDraft}
              onConfirmSave={(name, items) => void handleConfirmAiSave(name, items)}
            />
          </motion.div>
        ) : omrResult ? (
          <motion.div
            key={omrResult.draft_id ?? String(omrResult.result_id)}
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
          >
            <ResultCard
              result={omrResult}
              onOpenPreview={() => {
                setPreviewItem(null);
                setIsPreviewOpen(true);
              }}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(event) => void handleFileChange(event)}
      />

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-card px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:static sm:border-0 sm:bg-transparent sm:p-0">
        <Button
          type="button"
          onClick={handleOpenCamera}
          disabled={isScanning || isSavingAi || scanner.isOffline}
          className={`h-14 min-h-14 w-full gap-2 bg-primary text-base font-semibold text-primary-foreground hover:bg-primary/90 sm:w-auto sm:px-6 ${PRESS}`}
        >
          {isScanning ? (
            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
          ) : (
            <Camera className="size-5" aria-hidden="true" />
          )}
          {isAiExam ? "Ambil Foto Lembar Jawaban" : "Ambil Foto LJK"}
        </Button>
      </div>

      {activePreviewSrc ? (
        <Dialog
          open={isPreviewOpen}
          onOpenChange={(open) => {
            setIsPreviewOpen(open);
            if (!open) {
              setPreviewItem(null);
            }
          }}
        >
          <DialogContent className="max-h-[92dvh] overflow-auto border border-border bg-card sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>
                {previewItem
                  ? `Pratinjau lembar · No. ${previewItem.number}`
                  : `Pratinjau lembar - ${activePreviewTitle}`}
              </DialogTitle>
              <DialogDescription>
                {previewItem
                  ? `Jawaban siswa: ${previewItem.student_answer || "(Kosong)"} · Kunci: ${previewItem.expected_answer}`
                  : isAiExam
                    ? "Foto lembar jawaban siswa yang dipindai."
                    : "Foto LJK dengan hasil deteksi jawaban."}
              </DialogDescription>
            </DialogHeader>
            <img
              src={activePreviewSrc}
              alt={`Hasil koreksi ${activePreviewTitle}`}
              className="w-full rounded-lg border border-border"
            />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

interface ResultCardProps {
  result: ScanResult;
  onOpenPreview: () => void;
}

function ResultCard({ result, onOpenPreview }: ResultCardProps) {
  const previewSrc = toImageSrc(result.preview_image_base64);

  return (
    <Card className="border border-border bg-card ring-0">
      <CardContent className="space-y-4">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-muted-foreground">Skor</p>
            <p className="font-mono text-6xl leading-none font-bold tracking-tight text-foreground tabular-nums">
              {formatScore(result.score)}
            </p>
          </div>
          <p className="max-w-[50%] truncate text-right text-sm font-medium text-muted-foreground">
            {result.student_identifier}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Badge className="h-6 border border-status-ok/30 bg-status-ok-bg px-2.5 text-status-ok">
            Benar <span className="font-mono tabular-nums">{result.correct_count}</span>
          </Badge>
          <Badge className="h-6 border border-status-bad/30 bg-status-bad-bg px-2.5 text-status-bad">
            Salah <span className="font-mono tabular-nums">{result.wrong_count}</span>
          </Badge>
          <Badge className="h-6 border border-status-warn/30 bg-status-warn-bg px-2.5 text-status-warn">
            Ragu <span className="font-mono tabular-nums">{result.ambiguous_count}</span>
          </Badge>
        </div>

        {previewSrc ? (
          <button
            type="button"
            onClick={onOpenPreview}
            aria-label="Perbesar pratinjau foto hasil koreksi"
            className={`group relative block w-full cursor-zoom-in overflow-hidden rounded-lg border border-border bg-background focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none ${PRESS}`}
          >
            <img
              src={previewSrc}
              alt={`Pratinjau koreksi LJK ${result.student_identifier}`}
              className="max-h-80 w-full object-contain"
            />
            <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground">
              <Maximize2 className="size-3" aria-hidden="true" />
              Perbesar
            </span>
          </button>
        ) : null}
      </CardContent>
    </Card>
  );
}
