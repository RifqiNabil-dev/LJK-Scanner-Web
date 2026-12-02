import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Camera,
  FilePlus2,
  TableProperties,
} from "lucide-react";
import { AppHeader } from "@/components/layout/AppHeader";
import { TeacherWorkspaceGate } from "@/components/TeacherWorkspaceGate";
import { CreateExamTab } from "@/components/tabs/CreateExamTab";
import { ResultsTab } from "@/components/tabs/ResultsTab";
import { ScanTab } from "@/components/tabs/ScanTab";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
        isBackendOffline={Boolean(apiError?.isUnreachable)}
        teacherCode={teacherCode}
        teacherName={workspace?.name ?? ""}
        onSwitchWorkspace={handleSwitchWorkspace}
      />

      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-5 sm:px-6 sm:py-6">
        {apiError ? (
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
              onSwitchToCreate={() => setActiveTab("create")}
            />
          </TabsContent>

          <TabsContent value="create" className="mt-0">
            <CreateExamTab onCreated={handleExamCreated} />
          </TabsContent>

          <TabsContent value="results" className="mt-0">
            <ResultsTab activeExam={activeExam} />
          </TabsContent>
        </Tabs>
      </main>

      <Toaster position="top-right" />
      {workspace === null ? (
        <TeacherWorkspaceGate open onEnter={handleEnterWorkspace} />
      ) : null}
    </div>
  );
}

export default App;
