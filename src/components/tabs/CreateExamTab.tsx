import { useMemo, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createExam, isApiError } from "@/lib/api";
import type { AnswerKey, AnswerOption, Exam } from "@/types/omr";

interface CreateExamTabProps {
  onCreated: (exam: Exam) => void;
}

const OPTIONS: AnswerOption[] = ["A", "B", "C", "D", "E"];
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

export function CreateExamTab({ onCreated }: CreateExamTabProps) {
  const [title, setTitle] = useState("");
  const [className, setClassName] = useState("");
  const [rawKey, setRawKey] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { letters, ignored } = useMemo(() => parseKey(rawKey), [rawKey]);

  const cycleAnswer = (index: number) => {
    const next = [...letters];
    next[index] = OPTIONS[(OPTIONS.indexOf(next[index]) + 1) % OPTIONS.length];
    setRawKey(next.join(""));
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!title.trim() || !className.trim()) {
      setError("Judul ujian dan nama kelas wajib diisi.");
      return;
    }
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
  };

  return (
    <Card className="border border-slate-200 bg-white ring-0">
      <CardHeader>
        <CardTitle className="text-base font-semibold text-slate-900">
          Buat ujian dan kunci jawaban
        </CardTitle>
        <CardDescription>
          Ketik deretan huruf kunci jawaban, nomor soal terisi otomatis.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void handleSubmit(event)} className="space-y-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exam-title">Judul ujian</Label>
              <Input
                id="exam-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Contoh: PTS Matematika"
                maxLength={120}
                className="h-10 border-slate-200 bg-white"
                disabled={isSubmitting}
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
                className="h-10 border-slate-200 bg-white"
                disabled={isSubmitting}
              />
            </div>
          </div>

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
              className="w-full resize-y rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-base tracking-wider text-slate-900 uppercase transition-colors outline-none placeholder:text-slate-400 focus-visible:border-emerald-600 focus-visible:ring-3 focus-visible:ring-emerald-600/30 disabled:opacity-50 md:text-sm"
            />
            <p className="text-xs text-slate-500">
              Huruf yang diterima: A, B, C, D, E. Spasi dan tanda baca diabaikan.
              {ignored > 0 ? (
                <span className="font-medium text-amber-700">
                  {" "}
                  <span className="font-mono tabular-nums">{ignored}</span> karakter tidak valid diabaikan.
                </span>
              ) : null}
            </p>
          </div>

          <div className="space-y-2">
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-medium text-slate-900">Pratinjau kunci</p>
              <p className="text-sm text-slate-500">
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {letters.length}
                </span>{" "}
                soal
              </p>
            </div>
            {letters.length === 0 ? (
              <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-4 text-sm text-slate-500">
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
                        className={`flex w-full flex-col items-center rounded-md border border-slate-200 bg-slate-50 py-1 font-mono tabular-nums hover:bg-white focus-visible:ring-3 focus-visible:ring-emerald-600/40 focus-visible:outline-none ${PRESS}`}
                      >
                        <span className="text-[10px] leading-4 text-slate-500">{index + 1}</span>
                        <span className="text-base leading-5 font-semibold text-slate-900">
                          {letter}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-slate-500">Ketuk kotak untuk mengganti jawaban satu soal.</p>
              </>
            )}
          </div>

          {error ? (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          ) : null}

          <Button
            type="submit"
            disabled={isSubmitting}
            className={`h-11 w-full gap-2 bg-emerald-600 text-white hover:bg-emerald-700 sm:w-auto sm:px-6 ${PRESS}`}
          >
            {isSubmitting ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
            Simpan ujian
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
