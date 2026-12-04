import { useMemo, useState } from "react";
import {
  Check,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatScore, toImageSrc } from "@/lib/format";
import { SECTION_LABEL_MAP } from "@/lib/sections";
import type { AiGradedItem, AiScanDraft } from "@/types/omr";

interface AiScanReviewProps {
  draft: AiScanDraft;
  isSaving: boolean;
  onOpenPreview: (item?: AiGradedItem) => void;
  onDiscard: () => void;
  onConfirmSave: (studentIdentifier: string, items: AiGradedItem[]) => void;
}

const PRESS =
  "transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]";

function formatPts(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function clampPoints(value: number, maxPoints: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.max(0, Math.min(Math.round(value * 10) / 10, maxPoints));
}

function deriveStatus(
  item: AiGradedItem,
  awarded: number
): AiGradedItem["status"] {
  if (awarded >= item.max_points - 1e-6) {
    return "CORRECT";
  }
  if (awarded > 0) {
    return "PARTIAL";
  }
  if (!item.student_answer.trim()) {
    return "BLANK";
  }
  return "WRONG";
}

function statusBadgeMeta(status: AiGradedItem["status"]): {
  label: string;
  className: string;
} {
  switch (status) {
    case "CORRECT":
      return {
        label: "Benar",
        className: "border-status-ok/30 bg-status-ok-bg text-status-ok",
      };
    case "PARTIAL":
      return {
        label: "Sebagian",
        className: "border-status-warn/30 bg-status-warn-bg text-status-warn",
      };
    case "AMBIGUOUS":
      return {
        label: "Perlu Cek",
        className: "border-status-warn/30 bg-status-warn-bg text-status-warn",
      };
    case "BLANK":
      return {
        label: "Kosong",
        className: "border-border bg-secondary text-muted-foreground",
      };
    default:
      return {
        label: "Salah",
        className: "border-status-bad/30 bg-status-bad-bg text-status-bad",
      };
  }
}

export function AiScanReview({
  draft,
  isSaving,
  onOpenPreview,
  onDiscard,
  onConfirmSave,
}: AiScanReviewProps) {
  const [studentName, setStudentName] = useState(draft.student_identifier);
  const [items, setItems] = useState<AiGradedItem[]>(draft.items);
  const [nameError, setNameError] = useState<string | null>(null);

  const previewSrc = toImageSrc(draft.preview_image_base64);

  const liveSummary = useMemo(() => {
    let totalPoints = 0;
    let maxPoints = 0;
    let fullCount = 0;
    let partialCount = 0;
    let wrongCount = 0;

    for (const item of items) {
      totalPoints += item.points_awarded;
      maxPoints += item.max_points;
      if (item.status === "CORRECT") {
        fullCount += 1;
      } else if (item.status === "PARTIAL" || item.status === "AMBIGUOUS") {
        partialCount += 1;
      } else {
        wrongCount += 1;
      }
    }

    const score =
      maxPoints > 0 ? Math.round((totalPoints / maxPoints) * 10000) / 100 : 0;

    return {
      score,
      totalPoints: Math.round(totalPoints * 100) / 100,
      maxPoints: Math.round(maxPoints * 100) / 100,
      fullCount,
      partialCount,
      wrongCount,
    };
  }, [items]);

  const updateItemPoints = (index: number, nextRaw: number) => {
    setItems((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) {
          return item;
        }
        const awarded = clampPoints(nextRaw, item.max_points);
        return {
          ...item,
          points_awarded: awarded,
          status: deriveStatus(item, awarded),
        };
      })
    );
  };

  const handleSave = () => {
    const cleaned = studentName.trim();
    if (!cleaned) {
      setNameError("Nama atau nomor absen siswa wajib diisi sebelum menyimpan.");
      return;
    }
    setNameError(null);
    onConfirmSave(cleaned, items);
  };

  return (
    <Card className="border border-border bg-card ring-0">
      <CardContent className="space-y-5">
        {draft.is_fallback ? (
          <div
            role="status"
            className="rounded-lg border border-amber-500/40 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200"
          >
            ⚠️ Lembar ini diproses menggunakan model cadangan (AI Studio). Periksa kembali hasil bacaan tulisan tangan sebelum menyimpan.
          </div>
        ) : null}

        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-border pb-4">
          <div>
            <p className="text-sm text-muted-foreground">
              Skor Akhir (bisa disesuaikan)
            </p>
            <div className="mt-1 flex items-baseline gap-2.5">
              <p className="font-mono text-5xl leading-none font-bold tracking-tight text-foreground tabular-nums">
                {formatScore(liveSummary.score)}
              </p>
              <span className="font-mono text-sm text-muted-foreground tabular-nums">
                {formatPts(liveSummary.totalPoints)} / {formatPts(liveSummary.maxPoints)} poin
              </span>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            <Badge className="h-6 border border-status-ok/30 bg-status-ok-bg px-2.5 text-status-ok">
              Penuh <span className="font-mono tabular-nums">{liveSummary.fullCount}</span>
            </Badge>
            <Badge className="h-6 border border-status-warn/30 bg-status-warn-bg px-2.5 text-status-warn">
              Parsial <span className="font-mono tabular-nums">{liveSummary.partialCount}</span>
            </Badge>
            <Badge className="h-6 border border-status-bad/30 bg-status-bad-bg px-2.5 text-status-bad">
              Salah <span className="font-mono tabular-nums">{liveSummary.wrongCount}</span>
            </Badge>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <div className="space-y-1.5">
            <Label htmlFor="ai-reviewed-student">Nama / No. absen siswa</Label>
            <Input
              id="ai-reviewed-student"
              value={studentName}
              onChange={(event) => {
                setStudentName(event.target.value);
                if (nameError) {
                  setNameError(null);
                }
              }}
              maxLength={120}
              disabled={isSaving}
              className="h-10 border-border bg-card text-foreground"
            />
            {nameError ? (
              <p role="alert" className="text-xs text-status-bad">
                {nameError}
              </p>
            ) : null}
          </div>

          {previewSrc ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenPreview()}
              className={`h-10 gap-1.5 border-border bg-card text-foreground hover:bg-secondary ${PRESS}`}
            >
              <Maximize2 className="size-4" aria-hidden="true" />
              Lihat foto lembar
            </Button>
          ) : null}
        </div>

        <div className="space-y-2.5">
          <p className="text-sm font-medium text-foreground">
            Rincian koreksi per nomor
          </p>

          <div className="space-y-2">
            {items.map((item, index) => {
              const badge = statusBadgeMeta(item.status);
              return (
                <div
                  key={`${item.number}-${index}`}
                  className="rounded-lg border border-border bg-background p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                        No. {item.number}
                      </span>
                      <span className="rounded border border-border bg-card px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                        {SECTION_LABEL_MAP[item.section]}
                      </span>
                      <Badge className={`h-5 border px-2 text-[11px] ${badge.className}`}>
                        {badge.label}
                      </Badge>
                    </div>

                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={`Kurangi poin nomor ${item.number}`}
                        disabled={isSaving || item.points_awarded <= 0}
                        onClick={() => updateItemPoints(index, item.points_awarded - 0.5)}
                        className="size-8 border-border bg-card text-foreground hover:bg-secondary"
                      >
                        <Minus className="size-3.5" aria-hidden="true" />
                      </Button>

                      <Input
                        type="number"
                        min={0}
                        max={item.max_points}
                        step={0.5}
                        aria-label={`Poin nomor ${item.number}`}
                        value={item.points_awarded}
                        onChange={(event) => {
                          const parsed = Number(event.target.value);
                          if (Number.isFinite(parsed)) {
                            updateItemPoints(index, parsed);
                          }
                        }}
                        disabled={isSaving}
                        className="h-8 w-16 border-border bg-card text-center font-mono text-sm font-semibold text-foreground tabular-nums"
                      />

                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        aria-label={`Tambah poin nomor ${item.number}`}
                        disabled={isSaving || item.points_awarded >= item.max_points}
                        onClick={() => updateItemPoints(index, item.points_awarded + 0.5)}
                        className="size-8 border-border bg-card text-foreground hover:bg-secondary"
                      >
                        <Plus className="size-3.5" aria-hidden="true" />
                      </Button>

                      <span className="ml-1 font-mono text-xs text-muted-foreground tabular-nums">
                        / {formatPts(item.max_points)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-2 grid gap-1.5 text-xs sm:grid-cols-2">
                    <div className="rounded border border-border bg-card px-2.5 py-1.5">
                      <span className="text-muted-foreground">Jawaban siswa: </span>
                      <span className="font-medium text-foreground">
                        {item.student_answer || "(Kosong)"}
                      </span>
                    </div>
                    <div className="rounded border border-border bg-card px-2.5 py-1.5">
                      <span className="text-muted-foreground">Kunci: </span>
                      <span className="font-medium text-foreground">
                        {item.expected_answer}
                      </span>
                    </div>
                  </div>

                  {item.reason || previewSrc ? (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                        {item.reason ? `Catatan Auto: ${item.reason}` : ""}
                      </p>
                      {previewSrc ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => onOpenPreview(item)}
                          aria-label={`Lihat gambar lembar untuk nomor ${item.number}`}
                          className={`h-7 shrink-0 gap-1.5 border-border bg-card px-2.5 text-xs text-foreground hover:bg-secondary ${PRESS}`}
                        >
                          <ImageIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                          Lihat gambar
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            disabled={isSaving}
            onClick={onDiscard}
            className={`h-11 w-full gap-1.5 border-border bg-card text-foreground hover:bg-secondary sm:w-auto ${PRESS}`}
          >
            <RotateCcw className="size-4" aria-hidden="true" />
            Batal / Foto Ulang
          </Button>
          <Button
            type="button"
            disabled={isSaving}
            onClick={handleSave}
            className={`h-11 w-full gap-1.5 bg-primary text-primary-foreground hover:bg-primary/90 sm:w-auto sm:px-6 ${PRESS}`}
          >
            {isSaving ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="size-4" aria-hidden="true" />
            )}
            Simpan Nilai ke Rekap
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
