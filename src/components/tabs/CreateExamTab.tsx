import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Camera, Loader2, Plus, Sparkles, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ScannerStatusBanners } from "@/components/ScannerStatusBanners";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ScannerStatusController } from "@/hooks/useScannerStatus";
import {
  createExam,
  extractAnswerKeyFromPhoto,
  isApiError,
  isServerOfflineError,
} from "@/lib/api";
import { optimizeScanImage } from "@/lib/image";
import {
  createDefaultSectionWeights,
  QUESTION_SECTIONS,
} from "@/lib/sections";
import type {
  AnswerKey,
  AnswerOption,
  Exam,
  ExamType,
  QuestionKind,
  RubricItem,
} from "@/types/omr";

interface CreateExamTabProps {
  scanner: ScannerStatusController;
  onReconnect?: () => void;
  onCreated: (exam: Exam) => void;
}

const OPTIONS: AnswerOption[] = ["A", "B", "C", "D", "E"];
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const PRESS =
  "transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]";

function isOption(char: string): char is AnswerOption {
  return (OPTIONS as string[]).includes(char);
}

function parseKey(raw: string): { letters: AnswerOption[]; ignored: number } {
  const letters: AnswerOption[] = [];
  let ignored = 0;
  for (const char of raw.toUpperCase()) {
    if (/[\s,;.\-_|]/.test(char) || /\d/.test(char)) {
      continue;
    }
    if (isOption(char)) {
      letters.push(char);
    } else {
      ignored += 1;
    }
  }
  return { letters, ignored };
}

function formatPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function CreateExamTab({
  scanner,
  onReconnect,
  onCreated,
}: CreateExamTabProps) {
  const keyPhotoInputRef = useRef<HTMLInputElement>(null);

  const [examType, setExamType] = useState<ExamType>("omr");
  const [title, setTitle] = useState("");
  const [className, setClassName] = useState("");

  // State khusus mode OMR Bulatan
  const [rawKey, setRawKey] = useState("");

  // State khusus mode Lembar Asesmen AI (A-E)
  const [rubric, setRubric] = useState<RubricItem[]>([]);
  const [sectionWeights, setSectionWeights] = useState<Record<QuestionKind, number>>(
    () => createDefaultSectionWeights()
  );
  const [isExtracting, setIsExtracting] = useState(false);
  const [extractedWithFallback, setExtractedWithFallback] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkScannerStatus = scanner.checkStatus;

  useEffect(() => {
    if (examType === "ai_vision") {
      void checkScannerStatus();
    }
  }, [examType, checkScannerStatus]);

  const { letters, ignored } = useMemo(() => parseKey(rawKey), [rawKey]);

  const totalRubricPoints = useMemo(
    () => rubric.reduce((sum, item) => sum + (Number.isFinite(item.max_points) ? item.max_points : 0), 0),
    [rubric]
  );

  const cycleAnswer = (index: number) => {
    const next = [...letters];
    next[index] = OPTIONS[(OPTIONS.indexOf(next[index]) + 1) % OPTIONS.length];
    setRawKey(next.join(""));
  };

  const handleOpenKeyPhotoPicker = () => {
    if (scanner.isOffline) {
      return;
    }
    if (scanner.isFallback && !scanner.fallbackConsentAccepted) {
      scanner.reopenFallbackDialog();
      return;
    }
    keyPhotoInputRef.current?.click();
  };

  const handleExtractKeyPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file) {
      return;
    }

    if (file.type && !file.type.startsWith("image/")) {
      setError("Format file tidak didukung. Pilih foto gambar lembar kunci jawaban.");
      return;
    }

    setIsExtracting(true);
    setError(null);
    try {
      const prepared = await optimizeScanImage(file);
      if (prepared.size > MAX_UPLOAD_BYTES) {
        setError("Ukuran foto melebihi batas maksimal 15 MB.");
        return;
      }

      const extracted = await extractAnswerKeyFromPhoto(prepared);
      scanner.reportScanResult(extracted, "Ekstraksi kunci jawaban ini");
      setExtractedWithFallback(Boolean(extracted.is_fallback));

      if (extracted.items.length === 0) {
        setError("AI tidak menemukan jawaban pada foto. Pastikan foto jelas dan tegak.");
        return;
      }

      // Terapkan bobot default bagian yang sedang disetel guru
      const weightedItems = extracted.items.map((item) => ({
        ...item,
        max_points: sectionWeights[item.section] ?? item.max_points,
      }));
      setRubric(weightedItems);

      if (!title.trim() && extracted.detected_subject.trim()) {
        setTitle(extracted.detected_subject.trim().slice(0, 120));
      }

      toast.success(`${weightedItems.length} nomor kunci berhasil diekstrak dari foto`);
    } catch (err) {
      if (isServerOfflineError(err)) {
        scanner.reportServerOffline();
        setError(
          "Server pemindai sedang offline (kemungkinan gangguan listrik atau jaringan di server). Silakan coba beberapa saat lagi."
        );
        toast.error("Server pemindai sedang offline");
      } else {
        setError(isApiError(err) ? err.message : "Gagal mengekstrak kunci jawaban dari foto.");
      }
    } finally {
      setIsExtracting(false);
    }
  };

  const handleSectionWeightChange = (section: QuestionKind, rawValue: string) => {
    const parsed = Number(rawValue);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 100) {
      return;
    }
    setSectionWeights((prev) => ({ ...prev, [section]: parsed }));
    setRubric((prev) =>
      prev.map((item) =>
        item.section === section ? { ...item, max_points: parsed } : item
      )
    );
  };

  const handleAddRubricItem = () => {
    const nextNumber = String(rubric.length + 1);
    const lastSection: QuestionKind =
      rubric.length > 0 ? rubric[rubric.length - 1].section : "pg";
    setRubric((prev) => [
      ...prev,
      {
        number: nextNumber,
        section: lastSection,
        expected_answer: "",
        max_points: sectionWeights[lastSection],
      },
    ]);
  };

  const handleUpdateRubricItem = (
    index: number,
    patch: Partial<RubricItem>
  ) => {
    setRubric((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, ...patch } : item))
    );
  };

  const handleRemoveRubricItem = (index: number) => {
    setRubric((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!title.trim() || !className.trim()) {
      setError("Judul ujian dan nama kelas wajib diisi.");
      return;
    }

    if (examType === "omr") {
      if (letters.length === 0) {
        setError("Masukkan kunci jawaban terlebih dahulu.");
        return;
      }
      if (letters.length > 200) {
        setError("Jumlah soal melebihi batas maksimal 200 soal per ujian.");
        return;
      }

      const answerKey: AnswerKey = {};
      letters.forEach((letter, index) => {
        answerKey[String(index + 1)] = letter;
      });

      setIsSubmitting(true);
      setError(null);
      try {
        const exam = await createExam({
          title: title.trim(),
          class_name: className.trim(),
          exam_type: "omr",
          answer_key: answerKey,
        });
        toast.success(`Ujian "${exam.title}" dibuat`);
        setTitle("");
        setClassName("");
        setRawKey("");
        onCreated(exam);
      } catch (err) {
        setError(isApiError(err) ? err.message : "Gagal membuat ujian.");
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Mode Lembar Asesmen AI
    if (rubric.length === 0) {
      setError("Foto lembar kunci jawaban atau tambahkan soal rubrik terlebih dahulu.");
      return;
    }
    if (rubric.length > 100) {
      setError("Maksimal 100 soal untuk Lembar Auto Asesmen.");
      return;
    }

    const seenNumbers = new Set<string>();
    const cleanedRubric: RubricItem[] = [];
    for (const item of rubric) {
      const num = item.number.trim();
      const expected = item.expected_answer.trim();
      if (!num || !expected) {
        setError("Semua nomor soal dan kunci jawaban pada rubrik wajib diisi.");
        return;
      }
      if (seenNumbers.has(num)) {
        setError(`Nomor soal "${num}" duplikat. Gunakan nomor soal yang unik.`);
        return;
      }
      if (!Number.isFinite(item.max_points) || item.max_points <= 0 || item.max_points > 100) {
        setError(`Bobot poin pada soal nomor ${num} harus antara 0,5 hingga 100.`);
        return;
      }
      seenNumbers.add(num);
      cleanedRubric.push({
        number: num,
        section: item.section,
        expected_answer: expected,
        max_points: item.max_points,
      });
    }

    setIsSubmitting(true);
    setError(null);
    try {
      const exam = await createExam({
        title: title.trim(),
        class_name: className.trim(),
        exam_type: "ai_vision",
        rubric: cleanedRubric,
      });
      toast.success(`Ujian Auto "${exam.title}" dibuat`);
      setTitle("");
      setClassName("");
      setRubric([]);
      setExtractedWithFallback(false);
      onCreated(exam);
    } catch (err) {
      setError(isApiError(err) ? err.message : "Gagal membuat ujian.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Card className="border border-border bg-card ring-0">
      <CardHeader>
        <CardTitle className="text-base font-semibold text-foreground">
          Buat ujian dan kunci jawaban
        </CardTitle>
        <CardDescription>
          Pilih format LJK atau Lembar Auto Asesmen.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5">
          <div className="space-y-1.5">
            <Label>Format lembar jawaban</Label>
            <div
              role="radiogroup"
              aria-label="Format lembar jawaban"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              <button
                type="button"
                role="radio"
                aria-checked={examType === "omr"}
                onClick={() => {
                  setExamType("omr");
                  setError(null);
                }}
                disabled={isSubmitting || isExtracting}
                className={`flex flex-col items-start rounded-lg border p-3 text-left transition-colors ${
                  examType === "omr"
                    ? "border-brand-accent bg-brand-accent/5 text-foreground"
                    : "border-border bg-card text-muted-foreground hover:bg-secondary/60"
                }`}
              >
                <span className="text-sm font-semibold">LJK Manual</span>
                <span className="mt-0.5 text-xs text-muted-foreground">
                  Pilihan ganda A–E hitamkan bulatan, proses instan lokal.
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={examType === "ai_vision"}
                onClick={() => {
                  setExamType("ai_vision");
                  setError(null);
                }}
                disabled={isSubmitting || isExtracting}
                className={`flex flex-col items-start rounded-lg border p-3 text-left transition-colors ${
                  examType === "ai_vision"
                    ? "border-brand-accent bg-brand-accent/5 text-foreground"
                    : "border-border bg-card text-muted-foreground hover:bg-secondary/60"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
                  <Sparkles className="size-3.5 text-brand-accent" aria-hidden="true" />
                  Lembar Auto Asesmen
                </span>
                <span className="mt-0.5 text-xs text-muted-foreground">
                  Lembar jawaban yang dikoreksi secara otomatis.
                </span>
              </button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exam-title">Judul ujian</Label>
              <Input
                id="exam-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Contoh: SAS Bahasa Indonesia"
                maxLength={120}
                className="h-10 border-border bg-card text-foreground"
                disabled={isSubmitting || isExtracting}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exam-class">Nama kelas</Label>
              <Input
                id="exam-class"
                value={className}
                onChange={(event) => setClassName(event.target.value)}
                placeholder="Contoh: 8B"
                maxLength={60}
                className="h-10 border-border bg-card text-foreground"
                disabled={isSubmitting || isExtracting}
              />
            </div>
          </div>

          {examType === "omr" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="exam-key">Input kunci cepat</Label>
                <textarea
                  id="exam-key"
                  value={rawKey}
                  onChange={(event) => setRawKey(event.target.value)}
                  placeholder="ABCDEDBA..."
                  rows={3}
                  autoCapitalize="characters"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={isSubmitting}
                  className="w-full resize-y rounded-lg border border-border bg-card px-2.5 py-2 font-mono text-base tracking-wider text-foreground uppercase transition-colors outline-none placeholder:text-text-tertiary focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-50 md:text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  Huruf yang diterima: A, B, C, D, E. Spasi dan tanda baca diabaikan.
                  {ignored > 0 ? (
                    <span className="font-medium text-status-warn">
                      {" "}
                      <span className="font-mono tabular-nums">{ignored}</span> karakter tidak valid diabaikan.
                    </span>
                  ) : null}
                </p>
              </div>

              <div className="space-y-2">
                <div className="flex items-baseline justify-between">
                  <p className="text-sm font-medium text-foreground">
                    Pratinjau kunci
                  </p>
                  <p className="text-sm text-muted-foreground">
                    <span className="font-mono font-semibold text-foreground tabular-nums">
                      {letters.length}
                    </span>{" "}
                    soal
                  </p>
                </div>
                {letters.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border bg-background p-4 text-sm text-muted-foreground">
                    Pratinjau nomor soal akan muncul di sini setelah Anda mengetik kunci.
                  </p>
                ) : (
                  <>
                    <ul className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                      {letters.map((letter, index) => (
                        <li key={index}>
                          <button
                            type="button"
                            onClick={() => cycleAnswer(index)}
                            disabled={isSubmitting}
                            aria-label={`Soal ${index + 1}, jawaban ${letter}. Ketuk untuk mengganti.`}
                            className={`flex w-full flex-col items-center rounded-md border border-border bg-background py-1 font-mono tabular-nums hover:bg-secondary focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none ${PRESS}`}
                          >
                            <span className="text-[10px] leading-4 text-muted-foreground">
                              {index + 1}
                            </span>
                            <span className="text-base leading-5 font-semibold text-foreground">
                              {letter}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    <p className="text-xs text-muted-foreground">
                      Ketuk kotak untuk mengganti jawaban satu soal.
                    </p>
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <ScannerStatusBanners
                scanner={scanner}
                showFallbackWarning={examType === "ai_vision"}
                onRetryReconnect={onReconnect}
              />

              <div className="flex flex-col gap-3 rounded-lg border border-border bg-background p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-0.5">
                  <p className="text-sm font-semibold text-foreground">
                    Ekstrak otomatis dari foto kunci jawaban
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Foto lembar kunci tulisan tangan guru, lalu cek atau ubah poin per nomor di bawah.
                  </p>
                </div>
                <input
                  ref={keyPhotoInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(event) => void handleExtractKeyPhoto(event)}
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={isExtracting || isSubmitting || scanner.isOffline}
                  onClick={handleOpenKeyPhotoPicker}
                  className={`h-10 shrink-0 gap-1.5 border-border bg-card text-foreground hover:bg-secondary ${PRESS}`}
                >
                  {isExtracting ? (
                    <Loader2 className="size-4 animate-spin text-brand-accent" aria-hidden="true" />
                  ) : (
                    <Camera className="size-4 text-brand-accent" aria-hidden="true" />
                  )}
                  {isExtracting ? "Membaca kunci..." : "Foto / Unggah Kunci"}
                </Button>
              </div>

              {extractedWithFallback && rubric.length > 0 ? (
                <div
                  role="status"
                  className="rounded-lg border border-amber-500/40 bg-amber-50 px-3 py-2.5 text-xs font-medium text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200"
                >
                  ⚠️ Kunci jawaban ini diekstrak menggunakan model cadangan (AI Studio). Periksa kembali setiap nomor dan teks jawaban sebelum menyimpan ujian.
                </div>
              ) : null}

              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium text-foreground">
                    Bobot poin default per bagian
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Mengubah angka langsung memperbarui poin soal di bagian tersebut.
                  </p>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {QUESTION_SECTIONS.map((sec) => (
                    <label
                      key={sec.id}
                      className="flex flex-col justify-between gap-1.5 rounded-lg border border-border bg-background p-2.5"
                    >
                      <span className="text-xs leading-snug font-medium text-muted-foreground">
                        {sec.shortLabel}
                      </span>
                      <Input
                        type="number"
                        min={0.5}
                        max={100}
                        step={0.5}
                        value={sectionWeights[sec.id]}
                        onChange={(event) =>
                          handleSectionWeightChange(sec.id, event.target.value)
                        }
                        disabled={isSubmitting || isExtracting}
                        className="h-8 border-border bg-card font-mono text-sm text-foreground tabular-nums"
                      />
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-medium text-foreground">
                    Daftar kunci &amp; bobot nilai
                  </p>
                  <div className="flex items-center gap-3">
                    <span className="text-xs text-muted-foreground">
                      <span className="font-mono font-semibold text-foreground tabular-nums">
                        {rubric.length}
                      </span>{" "}
                      soal · Total{" "}
                      <span className="font-mono font-semibold text-status-ok tabular-nums">
                        {formatPoints(totalRubricPoints)}
                      </span>{" "}
                      poin (skala 0–100)
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleAddRubricItem}
                      disabled={isSubmitting || isExtracting}
                      className="h-8 gap-1 border-border bg-card text-xs text-foreground hover:bg-secondary"
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      Tambah soal
                    </Button>
                  </div>
                </div>

                {rubric.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border bg-background p-4 text-sm text-muted-foreground">
                    Belum ada soal. Unggah foto kunci jawaban di atas atau klik &ldquo;Tambah soal&rdquo; untuk mengisi manual.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {rubric.map((item, index) => (
                      <div
                        key={index}
                        className="grid grid-cols-1 gap-2 rounded-lg border border-border bg-background p-3 sm:grid-cols-[72px_188px_1fr_84px_36px] sm:items-start"
                      >
                        <div className="flex items-center gap-2 sm:block">
                          <span className="text-xs text-muted-foreground sm:hidden">No.</span>
                          <Input
                            aria-label={`Nomor soal baris ${index + 1}`}
                            value={item.number}
                            onChange={(event) =>
                              handleUpdateRubricItem(index, {
                                number: event.target.value,
                              })
                            }
                            maxLength={16}
                            disabled={isSubmitting}
                            className="h-9 border-border bg-card font-mono text-sm text-foreground tabular-nums"
                          />
                        </div>

                        <select
                          aria-label={`Bagian soal ${item.number}`}
                          value={item.section}
                          onChange={(event) => {
                            const nextSection = event.target.value as QuestionKind;
                            handleUpdateRubricItem(index, {
                              section: nextSection,
                              max_points: sectionWeights[nextSection],
                            });
                          }}
                          disabled={isSubmitting}
                          className="h-9 rounded-lg border border-border bg-card px-2 text-xs font-medium text-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
                        >
                          {QUESTION_SECTIONS.map((sec) => (
                            <option key={sec.id} value={sec.id}>
                              {sec.shortLabel}
                            </option>
                          ))}
                        </select>

                        {item.section === "uraian" ? (
                          <textarea
                            aria-label={`Kunci jawaban soal ${item.number}`}
                            value={item.expected_answer}
                            onChange={(event) =>
                              handleUpdateRubricItem(index, {
                                expected_answer: event.target.value,
                              })
                            }
                            rows={2}
                            maxLength={1000}
                            placeholder="Poin-poin kunci jawaban uraian..."
                            disabled={isSubmitting}
                            className="w-full resize-y rounded-lg border border-border bg-card px-2.5 py-1.5 text-sm text-foreground outline-none placeholder:text-text-tertiary focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
                          />
                        ) : (
                          <Input
                            aria-label={`Kunci jawaban soal ${item.number}`}
                            value={item.expected_answer}
                            onChange={(event) =>
                              handleUpdateRubricItem(index, {
                                expected_answer: event.target.value,
                              })
                            }
                            maxLength={1000}
                            placeholder={
                              item.section === "pg"
                                ? "A"
                                : item.section === "pg_kompleks"
                                  ? "B, C"
                                  : item.section === "menjodohkan"
                                    ? "1-A, 2-C, 3-D, 4-B"
                                    : "Jawaban singkat..."
                            }
                            disabled={isSubmitting}
                            className="h-9 border-border bg-card text-sm text-foreground"
                          />
                        )}

                        <div className="flex items-center gap-1.5 sm:block">
                          <span className="text-xs text-muted-foreground sm:hidden">
                            Maks poin:
                          </span>
                          <Input
                            aria-label={`Bobot maksimal soal ${item.number}`}
                            type="number"
                            min={0.5}
                            max={100}
                            step={0.5}
                            value={item.max_points}
                            onChange={(event) => {
                              const parsed = Number(event.target.value);
                              if (Number.isFinite(parsed) && parsed >= 0) {
                                handleUpdateRubricItem(index, { max_points: parsed });
                              }
                            }}
                            disabled={isSubmitting}
                            className="h-9 border-border bg-card font-mono text-sm text-foreground tabular-nums"
                          />
                        </div>

                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`Hapus soal ${item.number}`}
                          onClick={() => handleRemoveRubricItem(index)}
                          disabled={isSubmitting}
                          className="size-9 text-text-tertiary hover:bg-status-bad-bg hover:text-status-bad"
                        >
                          <Trash2 className="size-4" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {error ? (
            <p role="alert" className="text-sm text-status-bad">
              {error}
            </p>
          ) : null}

          <Button
            type="submit"
            disabled={isSubmitting || isExtracting}
            className={`h-11 w-full gap-2 bg-primary text-primary-foreground hover:bg-primary/90 sm:w-auto sm:px-6 ${PRESS}`}
          >
            {isSubmitting ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            Simpan ujian
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
