import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  FilePlus2,
  TableProperties,
} from "lucide-react";
import { Analytics } from "@vercel/analytics/react";
import { AppHeader } from "@/components/layout/AppHeader";
import { TeacherWorkspaceGate } from "@/components/TeacherWorkspaceGate";
import { CreateExamTab } from "@/components/tabs/CreateExamTab";
import { ResultsTab } from "@/components/tabs/ResultsTab";
import { ScanTab } from "@/components/tabs/ScanTab";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useScannerStatus } from "@/hooks/useScannerStatus";
import { ApiError, getExams, isApiError } from "@/lib/api";
import {
  clearWorkspace,
  getStoredWorkspace,
  getTeacherCode,
  saveWorkspace,
  type StoredWorkspace,
} from "@/lib/workspace";
import type { Exam } from "@/types/omr";

type AppTab = "scan" | "create" | "results";

function isAppTab(value: string): value is AppTab {
  return value === "scan" || value === "create" || value === "results";
}

function toExamLoadError(error: unknown): ApiError {
  if (isApiError(error)) {
    return error;
  }
  return new ApiError("Terjadi kesalahan saat memuat daftar ujian.", {
    code: "NETWORK_ERROR",
    isUnreachable: true,
    cause: error,
  });
}

export function App() {
  const [workspace, setWorkspace] = useState<StoredWorkspace | null>(() =>
    getStoredWorkspace()
  );
  const teacherCode = workspace?.code ?? null;
  const [activeTab, setActiveTab] = useState<AppTab>("scan");
  const [exams, setExams] = useState<Exam[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>("");
  const [isLoadingExams, setIsLoadingExams] = useState<boolean>(
    () => getTeacherCode() !== null
  );
  const [apiError, setApiError] = useState<ApiError | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const scanner = useScannerStatus();

  const applyLoadedExams = useCallback((data: Exam[]) => {
    setExams(data);
    setApiError(null);
    setSelectedExamId((prev) => {
      if (prev && data.some((exam) => String(exam.id) === prev)) {
        return prev;
      }
      return data.length > 0 ? String(data[0].id) : "";
    });
  }, []);

  const handleRefreshExams = useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setIsLoadingExams(true);
    setApiError(null);

    try {
      const data = await getExams(controller.signal);
      if (!controller.signal.aborted) {
        applyLoadedExams(data);
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setApiError(toExamLoadError(error));
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setIsLoadingExams(false);
      }
    }
  }, [applyLoadedExams]);

  useEffect(() => {
    if (!teacherCode) {
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    getExams(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          applyLoadedExams(data);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setApiError(toExamLoadError(error));
        }
      })
      .finally(() => {
        if (abortControllerRef.current === controller) {
          setIsLoadingExams(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [applyLoadedExams, teacherCode]);

  const handleExamCreated = useCallback((exam: Exam) => {
    setExams((prev) => [exam, ...prev.filter((item) => String(item.id) !== String(exam.id))]);
    setSelectedExamId(String(exam.id));
    setActiveTab("scan");
  }, []);

  const handleEnterWorkspace = useCallback((next: StoredWorkspace) => {
    saveWorkspace(next);
    setExams([]);
    setSelectedExamId("");
    setApiError(null);
    setIsLoadingExams(true);
    setActiveTab("scan");
    setWorkspace(next);
  }, []);

  const handleSwitchWorkspace = useCallback(() => {
    abortControllerRef.current?.abort();
    clearWorkspace();
    setExams([]);
    setSelectedExamId("");
    setApiError(null);
    setIsLoadingExams(false);
    setWorkspace(null);
  }, []);

  const activeExam = useMemo(
    () => exams.find((exam) => String(exam.id) === selectedExamId) ?? null,
    [exams, selectedExamId]
  );

  const handleReconnect = useCallback(() => {
    if (teacherCode && apiError?.isUnreachable) {
      void handleRefreshExams();
    }
  }, [apiError?.isUnreachable, handleRefreshExams, teacherCode]);

  const handleTabChange = (value: string) => {
    if (isAppTab(value)) {
      setActiveTab(value);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <AppHeader
        exams={exams}
        selectedExamId={selectedExamId}
        onSelectExam={setSelectedExamId}
        onRefreshExams={() => void handleRefreshExams()}
        isLoadingExams={isLoadingExams}
        isBackendOffline={Boolean(apiError?.isUnreachable) || scanner.isOffline}
        teacherCode={teacherCode}
        teacherName={workspace?.name ?? ""}
        onSwitchWorkspace={handleSwitchWorkspace}
      />

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6 sm:py-6">
        {apiError &&
        !(apiError.isUnreachable && scanner.isOffline && (activeTab === "scan" || activeTab === "create")) ? (
          <div
            role="alert"
            className="mb-5 flex flex-col justify-between gap-3 rounded-lg border border-status-bad/30 bg-status-bad-bg p-4 text-status-bad sm:flex-row sm:items-center"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="mt-0.5 size-4 shrink-0 text-status-bad"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="text-sm font-semibold">
                  {apiError.isUnreachable
                    ? "Server Tidak Terjangkau"
                    : "Gagal Memuat Data Ujian"}
                </p>
                <p className="text-sm opacity-90">{apiError.message}</p>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 self-start border-status-bad/30 bg-card text-status-bad hover:bg-status-bad-bg sm:self-center"
              onClick={() => void handleRefreshExams()}
              disabled={isLoadingExams}
            >
              Coba Lagi
            </Button>
          </div>
        ) : null}

        <Tabs
          value={activeTab}
          onValueChange={handleTabChange}
          className="w-full space-y-5"
        >
          <TabsList className="grid w-full grid-cols-3 border border-border bg-secondary p-1 group-data-horizontal/tabs:h-11 sm:inline-flex sm:w-fit sm:group-data-horizontal/tabs:h-10">
            <TabsTrigger
              value="scan"
              className="gap-1.5 px-3 text-muted-foreground data-active:bg-card data-active:text-foreground"
            >
              <Camera className="size-4" aria-hidden="true" />
              <span>Scan LJK</span>
            </TabsTrigger>
            <TabsTrigger
              value="create"
              className="gap-1.5 px-3 text-muted-foreground data-active:bg-card data-active:text-foreground"
            >
              <FilePlus2 className="size-4" aria-hidden="true" />
              <span>Buat Ujian</span>
            </TabsTrigger>
            <TabsTrigger
              value="results"
              className="gap-1.5 px-3 text-muted-foreground data-active:bg-card data-active:text-foreground"
            >
              <TableProperties className="size-4" aria-hidden="true" />
              <span>Rekap Nilai</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="scan" className="mt-0">
            <ScanTab
              key={activeExam ? String(activeExam.id) : "none"}
              activeExam={activeExam}
              scanner={scanner}
              onReconnect={handleReconnect}
              onSwitchToCreate={() => setActiveTab("create")}
            />
          </TabsContent>

          <TabsContent value="create" className="mt-0">
            <CreateExamTab
              scanner={scanner}
              onReconnect={handleReconnect}
              onCreated={handleExamCreated}
            />
          </TabsContent>

          <TabsContent value="results" className="mt-0">
            <ResultsTab activeExam={activeExam} />
          </TabsContent>
        </Tabs>
      </main>

      <footer
        className={`mt-auto border-t border-border bg-card/60 ${
          activeTab === "scan" && activeExam
            ? "pb-[calc(5.5rem+env(safe-area-inset-bottom))] sm:pb-0"
            : ""
        }`}
      >
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-2 px-4 py-4 text-xs text-muted-foreground sm:flex-row sm:px-6">
          <p className="font-medium text-foreground">Ruang Koreksi</p>
          <p className="flex items-center gap-1.5">
            <span>Dibuat oleh</span>
            <a
              href="https://github.com/RifqiNabil-dev"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium text-foreground underline-offset-4 transition-colors hover:text-brand-accent hover:underline focus-visible:rounded focus-visible:outline-2 focus-visible:outline-ring"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="currentColor"
                className="size-3.5"
                aria-hidden="true"
              >
                <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.87-1.54-3.87-1.54-.52-1.33-1.28-1.69-1.28-1.69-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.71 1.26 3.37.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.18-3.08-.12-.29-.51-1.46.11-3.04 0 0 .97-.31 3.16 1.18a10.9 10.9 0 0 1 5.76 0c2.19-1.49 3.16-1.18 3.16-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.08 0 4.41-2.69 5.39-5.26 5.67.41.36.78 1.06.78 2.14 0 1.55-.01 2.8-.01 3.18 0 .31.21.68.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
              </svg>
              <span>RifqiNabil-dev</span>
            </a>
          </p>
        </div>
      </footer>

      <Toaster position="top-right" />
      {workspace === null ? (
        <TeacherWorkspaceGate open onEnter={handleEnterWorkspace} />
      ) : null}
      <Analytics />
    </div>
  );
}

export default App;
