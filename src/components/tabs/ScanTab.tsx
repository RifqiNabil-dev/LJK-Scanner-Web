import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { AlertTriangle, Camera, Loader2, Maximize2 } from "lucide-react";
import { toast } from "sonner";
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
import { isApiError, scanSheet } from "@/lib/api";
import { formatScore, toImageSrc } from "@/lib/format";
import { optimizeScanImage } from "@/lib/image";
import type { Exam, ScanResult } from "@/types/omr";

interface ScanTabProps {
  activeExam: Exam | null;
  onSwitchToCreate: () => void;
}

const EASE_OUT = [0.23, 1, 0.32, 1] as const;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const PRESS =
  "transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]";

export function ScanTab({ activeExam, onSwitchToCreate }: ScanTabProps) {
  const reduceMotion = useReducedMotion();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [studentIdentifier, setStudentIdentifier] = useState("");
  const [isScanning, setIsScanning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPreviewOpen, setIsPreviewOpen] = useState(false);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const handleOpenCamera = () => {
    if (!studentIdentifier.trim()) {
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

      const data = await scanSheet(
        activeExam.id,
        studentIdentifier.trim(),
        preparedFile,
        controller.signal
      );
      if (controller.signal.aborted) {
        return;
      }
      setResult(data);
      setStudentIdentifier("");
      toast.success(`LJK ${data.student_identifier} berhasil dikoreksi`);
    } catch (err) {
      if (controller.signal.aborted) {
        return;
      }
      const message = isApiError(err) ? err.message : "Gagal mengirim foto LJK.";
      setError(message);
      toast.error("Koreksi gagal");
    } finally {
      if (abortRef.current === controller) {
        setIsScanning(false);
      }
    }
  };

  if (!activeExam) {
    return (
      <Card className="border border-slate-200 bg-white ring-0">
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
            className={`h-10 border-slate-200 bg-white ${PRESS}`}
            onClick={onSwitchToCreate}
          >
            Buat ujian baru
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:pb-0">
      <Card className="border border-slate-200 bg-white ring-0">
        <CardHeader>
          <CardTitle className="text-base font-semibold text-slate-900">
            {activeExam.title}
          </CardTitle>
          <CardDescription>Kelas {activeExam.class_name}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-1.5">
          <Label htmlFor="student-identifier">Nama / No. absen siswa</Label>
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
            placeholder="Contoh: 12 - Budi Santoso"
            autoComplete="off"
            enterKeyHint="done"
            maxLength={120}
            disabled={isScanning}
            aria-invalid={error !== null && !studentIdentifier.trim()}
            className="h-12 border-slate-200 bg-white"
          />
        </CardContent>
      </Card>

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50/70 p-3 text-sm text-red-800"
        >
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden="true" />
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
            className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600"
          >
            <Loader2 className="size-5 animate-spin text-emerald-600" aria-hidden="true" />
            Mengirim dan mengoreksi foto LJK...
          </motion.div>
        ) : result ? (
          <motion.div
            key={String(result.result_id)}
            initial={reduceMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: EASE_OUT }}
          >
            <ResultCard result={result} onOpenPreview={() => setIsPreviewOpen(true)} />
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

      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:static sm:border-0 sm:bg-transparent sm:p-0">
        <Button
          type="button"
          onClick={handleOpenCamera}
          disabled={isScanning}
          className={`h-14 min-h-14 w-full gap-2 bg-emerald-600 text-base font-semibold text-white hover:bg-emerald-700 sm:w-auto sm:px-6 ${PRESS}`}
        >
          {isScanning ? (
            <Loader2 className="size-5 animate-spin" aria-hidden="true" />
          ) : (
            <Camera className="size-5" aria-hidden="true" />
          )}
          Ambil Foto LJK
        </Button>
      </div>

      {result && toImageSrc(result.preview_image_base64) ? (
        <Dialog open={isPreviewOpen} onOpenChange={setIsPreviewOpen}>
          <DialogContent className="max-h-[92dvh] overflow-auto border border-slate-200 bg-white sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>Pratinjau koreksi - {result.student_identifier}</DialogTitle>
              <DialogDescription>
                Foto LJK dengan hasil deteksi jawaban.
              </DialogDescription>
            </DialogHeader>
            <img
              src={toImageSrc(result.preview_image_base64)}
              alt={`Hasil koreksi LJK ${result.student_identifier}`}
              className="w-full rounded-lg border border-slate-200"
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
    <Card className="border border-slate-200 bg-white ring-0">
      <CardContent className="space-y-4">
        <div className="flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm text-slate-500">Skor</p>
            <p className="font-mono text-6xl leading-none font-bold tracking-tight text-slate-900 tabular-nums">
              {formatScore(result.score)}
            </p>
          </div>
          <p className="max-w-[50%] truncate text-right text-sm font-medium text-slate-700">
            {result.student_identifier}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Badge className="h-6 border border-emerald-200 bg-emerald-50 px-2.5 text-emerald-700">
            Benar <span className="font-mono tabular-nums">{result.correct_count}</span>
          </Badge>
          <Badge className="h-6 border border-red-200 bg-red-50 px-2.5 text-red-700">
            Salah <span className="font-mono tabular-nums">{result.wrong_count}</span>
          </Badge>
          <Badge className="h-6 border border-amber-200 bg-amber-50 px-2.5 text-amber-700">
            Ragu <span className="font-mono tabular-nums">{result.ambiguous_count}</span>
          </Badge>
        </div>

        {previewSrc ? (
          <button
            type="button"
            onClick={onOpenPreview}
            aria-label="Perbesar pratinjau foto hasil koreksi"
            className={`group relative block w-full cursor-zoom-in overflow-hidden rounded-lg border border-slate-200 bg-slate-50 focus-visible:ring-3 focus-visible:ring-emerald-600/40 focus-visible:outline-none ${PRESS}`}
          >
            <img
              src={previewSrc}
              alt={`Pratinjau koreksi LJK ${result.student_identifier}`}
              className="max-h-80 w-full object-contain"
            />
            <span className="absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700">
              <Maximize2 className="size-3" aria-hidden="true" />
              Perbesar
            </span>
          </button>
        ) : null}
      </CardContent>
    </Card>
  );
}
