import { RefreshCw, ScanLine } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { WorkspaceBadge } from "@/components/layout/WorkspaceBadge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Exam } from "@/types/omr";

interface AppHeaderProps {
  exams: Exam[];
  selectedExamId: string;
  onSelectExam: (examId: string) => void;
  onRefreshExams: () => void;
  isLoadingExams: boolean;
  isBackendOffline: boolean;
  teacherCode: string | null;
  teacherName: string;
  onSwitchWorkspace: () => void;
}

export function AppHeader({
  exams,
  selectedExamId,
  onSelectExam,
  onRefreshExams,
  isLoadingExams,
  isBackendOffline,
  teacherCode,
  teacherName,
  onSwitchWorkspace,
}: AppHeaderProps) {
  const workspaceBadge = teacherCode ? (
    <WorkspaceBadge
      teacherCode={teacherCode}
      teacherName={teacherName}
      onSwitchWorkspace={onSwitchWorkspace}
    />
  ) : null;

  const selectPlaceholder = isLoadingExams
    ? "Memuat sesi ujian..."
    : exams.length === 0
      ? "Belum ada sesi ujian"
      : "Pilih sesi ujian aktif";

  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-emerald-600 text-white">
              <ScanLine className="size-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-base font-semibold tracking-tight text-slate-900">
                LJK Scanner Web
              </h1>
              <p className="hidden text-xs text-slate-500 sm:block">
                Koreksi Lembar Jawaban Komputer
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
            {isBackendOffline ? (
              <ConnectionStatusBadge
                isLoading={isLoadingExams}
                isOffline={isBackendOffline}
                examCount={exams.length}
              />
            ) : null}
            {workspaceBadge}
          </div>
        </div>

        <div className="flex items-center gap-2 sm:min-w-80 sm:justify-end">
          <div className="hidden items-center gap-2 sm:flex">
            <ConnectionStatusBadge
              isLoading={isLoadingExams}
              isOffline={isBackendOffline}
              examCount={exams.length}
            />
            {workspaceBadge}
          </div>

          <div className="flex flex-1 items-center gap-1.5 sm:flex-initial">
            <Select
              value={selectedExamId || undefined}
              onValueChange={onSelectExam}
              disabled={isLoadingExams || exams.length === 0}
            >
              <SelectTrigger
                aria-label="Pilih sesi ujian aktif"
                className="w-full border-slate-200 bg-white text-slate-900 data-[size=default]:h-9 sm:w-64"
              >
                <SelectValue placeholder={selectPlaceholder} />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                {exams.map((exam) => (
                  <SelectItem key={String(exam.id)} value={String(exam.id)}>
                    <span className="truncate font-medium">{exam.title}</span>
                    <span className="ml-1.5 text-xs text-slate-500">
                      ({exam.class_name})
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-9 shrink-0 border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              onClick={onRefreshExams}
              disabled={isLoadingExams}
              aria-label="Muat ulang daftar ujian"
              title="Muat ulang daftar ujian"
            >
              <RefreshCw
                className={isLoadingExams ? "size-4 animate-spin" : "size-4"}
                aria-hidden="true"
              />
            </Button>
          </div>
        </div>
      </div>
    </header>
  );
}

interface ConnectionStatusBadgeProps {
  isLoading: boolean;
  isOffline: boolean;
  examCount: number;
}

function ConnectionStatusBadge({
  isLoading,
  isOffline,
  examCount,
}: ConnectionStatusBadgeProps) {
  if (isLoading) {
    return (
      <Badge
        variant="outline"
        className="border-slate-200 bg-slate-50 text-slate-600"
      >
        Menghubungkan...
      </Badge>
    );
  }

  if (isOffline) {
    return (
      <Badge
        variant="destructive"
        className="border border-red-200 bg-red-50 text-red-700"
      >
        Server Offline
      </Badge>
    );
  }

  return (
    <Badge
      variant="outline"
      className="border-emerald-200 bg-emerald-50 text-emerald-700"
    >
      <span className="font-mono tabular-nums">{examCount}</span> Sesi
    </Badge>
  );
}
