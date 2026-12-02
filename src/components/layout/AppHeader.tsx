import { RefreshCw } from "lucide-react";
import { BrandLogo } from "@/components/layout/BrandLogo";
import { ThemeToggle } from "@/components/layout/ThemeToggle";
import { WorkspaceBadge } from "@/components/layout/WorkspaceBadge";
import { Badge } from "@/components/ui/badge";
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
    <header className="sticky top-0 z-30 border-b border-border bg-card">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo className="size-8 shrink-0" />
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold tracking-tight text-foreground">
                Ruang Koreksi
              </h1>
              <p className="hidden text-xs text-muted-foreground sm:block">
                Koreksi lembar jawaban, lebih cepat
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
            <ThemeToggle />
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
                className="w-full border-border bg-card text-foreground data-[size=default]:h-9 sm:w-64 lg:w-80"
              >
                <SelectValue placeholder={selectPlaceholder} />
              </SelectTrigger>
              <SelectContent position="popper" align="end">
                {exams.map((exam) => (
                  <SelectItem key={String(exam.id)} value={String(exam.id)}>
                    <span className="truncate font-medium">{exam.title}</span>
                    <span className="ml-1.5 text-xs text-muted-foreground">
                      ({exam.class_name})
                    </span>
                    {exam.exam_type === "ai_vision" ? (
                      <span className="ml-1.5 rounded border border-brand-accent/40 bg-brand-accent/10 px-1 py-0.5 font-mono text-[10px] font-semibold text-brand-accent">
                        Auto
                      </span>
                    ) : null}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Button
              type="button"
              variant="outline"
              size="icon"
              className="size-9 shrink-0 border-border bg-card text-muted-foreground hover:bg-secondary hover:text-foreground"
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

            <div className="hidden sm:block">
              <ThemeToggle />
            </div>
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
        className="border-border bg-secondary text-muted-foreground"
      >
        Menghubungkan...
      </Badge>
    );
  }

  if (isOffline) {
    return (
      <Badge
        variant="destructive"
        className="border border-status-bad/30 bg-status-bad-bg text-status-bad"
      >
        Server Offline
      </Badge>
    );
  }

  return (
    <Badge
      variant="outline"
      className="border-status-ok/30 bg-status-ok-bg text-status-ok"
    >
      <span className="font-mono tabular-nums">{examCount}</span> Sesi
    </Badge>
  );
}
