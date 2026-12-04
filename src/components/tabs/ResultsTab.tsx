import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Download, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { deleteExamResult, getExamResults, isApiError } from "@/lib/api";
import { buildCsv, downloadCsv, slugify } from "@/lib/csv";
import { formatDateTime, formatScore } from "@/lib/format";
import type { Exam, ExamResultSummary } from "@/types/omr";

interface ResultsTabProps {
  activeExam: Exam | null;
}

interface FetchState {
  key: string;
  rows: ExamResultSummary[];
  error: string | null;
}

const PRESS =
  "transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]";

function formatDecimalId(value: number): string {
  return value.toLocaleString("id-ID", { maximumFractionDigits: 1 });
}

export function ResultsTab({ activeExam }: ResultsTabProps) {
  const [refreshToken, setRefreshToken] = useState(0);
  const [fetched, setFetched] = useState<FetchState | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ExamResultSummary | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const examId = activeExam ? String(activeExam.id) : null;
  const requestKey = examId !== null ? `${examId}:${refreshToken}` : null;

  useEffect(() => {
    if (examId === null || requestKey === null) {
      return;
    }
    const controller = new AbortController();

    getExamResults(examId, controller.signal)
      .then((rows) => {
        if (!controller.signal.aborted) {
          setFetched({ key: requestKey, rows, error: null });
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setFetched({
            key: requestKey,
            rows: [],
            error: isApiError(err) ? err.message : "Gagal memuat rekap nilai.",
          });
        }
      });

    return () => controller.abort();
  }, [examId, requestKey]);

  const isLoading = requestKey !== null && fetched?.key !== requestKey;
  const rows = useMemo(
    () => (fetched && fetched.key === requestKey ? fetched.rows : []),
    [fetched, requestKey]
  );
  const error = fetched && fetched.key === requestKey ? fetched.error : null;

  const stats = useMemo(() => {
    if (rows.length === 0) {
      return null;
    }
    const scores = rows.map((row) => row.score);
    const total = scores.reduce((sum, score) => sum + score, 0);
    return {
      count: rows.length,
      average: total / rows.length,
      highest: Math.max(...scores),
      lowest: Math.min(...scores),
    };
  }, [rows]);

  const ambiguousLabel =
    activeExam?.exam_type === "ai_vision" ? "Parsial" : "Ragu";

  const handleDownload = () => {
    if (!activeExam || rows.length === 0) {
      return;
    }
    const csv = buildCsv(
      ["No", "Siswa", "Skor", "Benar", "Salah", ambiguousLabel, "Waktu Koreksi"],
      rows.map((row, index) => [
        index + 1,
        row.student_identifier,
        formatDecimalId(row.score),
        row.correct_count,
        row.wrong_count,
        row.ambiguous_count,
        formatDateTime(row.created_at),
      ])
    );
    downloadCsv(`rekap-${slugify(activeExam.title)}-${slugify(activeExam.class_name)}.csv`, csv);
  };

  const handleConfirmDelete = async () => {
    if (!activeExam || !pendingDelete) {
      return;
    }
    const target = pendingDelete;
    setIsDeleting(true);
    try {
      await deleteExamResult(activeExam.id, target.id);
      setFetched((prev) =>
        prev && prev.key === requestKey
          ? {
              ...prev,
              rows: prev.rows.filter((item) => String(item.id) !== String(target.id)),
            }
          : prev
      );
      setPendingDelete(null);
      toast.success(`Data "${target.student_identifier}" dihapus dari rekap`);
    } catch (err) {
      toast.error(
        isApiError(err) ? err.message : "Gagal menghapus data hasil siswa."
      );
    } finally {
      setIsDeleting(false);
    }
  };

  if (!activeExam) {
    return (
      <Card className="border border-border bg-card ring-0">
        <CardHeader>
          <CardTitle className="text-base font-semibold">Rekap nilai</CardTitle>
          <CardDescription>
            Pilih sesi ujian di bagian atas untuk melihat nilai siswa.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-foreground">
            {activeExam.title}
          </h2>
          <p className="text-sm text-muted-foreground">
            Kelas {activeExam.class_name}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            className={`h-10 gap-1.5 border-border bg-card text-foreground hover:bg-secondary sm:h-9 ${PRESS}`}
            onClick={() => setRefreshToken((token) => token + 1)}
            disabled={isLoading}
          >
            <RefreshCw className={isLoading ? "animate-spin" : undefined} aria-hidden="true" />
            Muat ulang
          </Button>
          <Button
            type="button"
            className={`h-10 gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-secondary disabled:text-muted-foreground disabled:opacity-100 sm:h-9 ${PRESS}`}
            onClick={handleDownload}
            disabled={rows.length === 0}
          >
            <Download aria-hidden="true" />
            Unduh CSV
          </Button>
        </div>
      </div>

      {stats ? (
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <SummaryItem label="Peserta" value={String(stats.count)} />
          <SummaryItem label="Rata-rata kelas" value={formatDecimalId(stats.average)} />
          <SummaryItem label="Tertinggi" value={formatScore(stats.highest)} />
          <SummaryItem label="Terendah" value={formatScore(stats.lowest)} />
        </dl>
      ) : null}

      <Card className="border border-border bg-card ring-0">
        <CardContent className="px-0">
          {isLoading ? (
            <div
              role="status"
              className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground"
            >
              <Loader2 className="size-4 animate-spin text-brand-accent" aria-hidden="true" />
              Memuat rekap nilai...
            </div>
          ) : error ? (
            <div
              role="alert"
              className="mx-4 flex items-start gap-2.5 rounded-lg border border-status-bad/30 bg-status-bad-bg p-3 text-sm text-status-bad"
            >
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-status-bad" aria-hidden="true" />
              <p>{error}</p>
            </div>
          ) : rows.length === 0 ? (
            <p className="p-10 text-center text-sm text-muted-foreground">
              Belum ada LJK yang dikoreksi untuk ujian ini. Pindai LJK di tab Scan LJK.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow className="border-border hover:bg-transparent">
                  <TableHead className="w-12 pl-4 text-right text-text-tertiary">No</TableHead>
                  <TableHead className="text-text-tertiary">Siswa</TableHead>
                  <TableHead className="text-right text-text-tertiary">Skor</TableHead>
                  <TableHead className="text-right text-text-tertiary">Benar</TableHead>
                  <TableHead className="text-right text-text-tertiary">Salah</TableHead>
                  <TableHead className="text-right text-text-tertiary">{ambiguousLabel}</TableHead>
                  <TableHead className="text-right text-text-tertiary">Waktu koreksi</TableHead>
                  <TableHead className="w-16 pr-4 text-right text-text-tertiary">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={String(row.id)} className="border-border">
                    <TableCell className="pl-4 text-right font-mono text-muted-foreground tabular-nums">
                      {index + 1}
                    </TableCell>
                    <TableCell className="font-medium text-foreground">
                      {row.student_identifier}
                    </TableCell>
                    <TableCell className="text-right font-mono font-semibold text-foreground tabular-nums">
                      {formatScore(row.score)}
                    </TableCell>
                    <TableCell className="text-right font-mono text-status-ok tabular-nums">
                      {row.correct_count}
                    </TableCell>
                    <TableCell className="text-right font-mono text-status-bad tabular-nums">
                      {row.wrong_count}
                    </TableCell>
                    <TableCell className="text-right font-mono text-status-warn tabular-nums">
                      {row.ambiguous_count}
                    </TableCell>
                    <TableCell className="text-right font-mono text-xs text-muted-foreground tabular-nums">
                      {formatDateTime(row.created_at)}
                    </TableCell>
                    <TableCell className="pr-4 text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => setPendingDelete(row)}
                        aria-label={`Hapus hasil ${row.student_identifier}`}
                        title="Hapus data siswa"
                        className="size-8 text-text-tertiary hover:bg-status-bad-bg hover:text-status-bad"
                      >
                        <Trash2 className="size-4" aria-hidden="true" />
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open && !isDeleting) {
            setPendingDelete(null);
          }
        }}
      >
        <DialogContent className="border border-border bg-card sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-foreground">
              Hapus data siswa?
            </DialogTitle>
            <DialogDescription>
              {pendingDelete ? (
                <>
                  Nilai milik{" "}
                  <span className="font-medium text-foreground">
                    {pendingDelete.student_identifier}
                  </span>{" "}
                  (Skor{" "}
                  <span className="font-mono font-semibold text-foreground tabular-nums">
                    {formatScore(pendingDelete.score)}
                  </span>
                  ) akan dihapus permanen dari rekap ujian ini agar Anda bisa
                  melakukan koreksi ulang.
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => setPendingDelete(null)}
              className="h-9 border-border bg-card text-foreground hover:bg-secondary"
            >
              Batal
            </Button>
            <Button
              type="button"
              disabled={isDeleting}
              onClick={() => void handleConfirmDelete()}
              className={`h-9 gap-1.5 border border-status-bad/40 bg-status-bad-bg text-status-bad hover:bg-status-bad/20 ${PRESS}`}
            >
              {isDeleting ? (
                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="size-4" aria-hidden="true" />
              )}
              Hapus
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SummaryItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-mono text-2xl font-bold text-foreground tabular-nums">
        {value}
      </dd>
    </div>
  );
}
