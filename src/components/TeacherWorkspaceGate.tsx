import { useState, type FormEvent } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { createWorkspace, isApiError, verifyWorkspace } from "@/lib/api";
import { copyToClipboard } from "@/lib/workspace";
import type { Workspace } from "@/types/omr";

interface TeacherWorkspaceGateProps {
  open: boolean;
  onEnter: (workspace: Workspace) => void;
}

type GateTab = "create" | "join";

function errorMessage(error: unknown, fallback: string): string {
  return isApiError(error) ? error.message : fallback;
}

export function TeacherWorkspaceGate({ open, onEnter }: TeacherWorkspaceGateProps) {
  const [tab, setTab] = useState<GateTab>("create");

  const [teacherName, setTeacherName] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdWorkspace, setCreatedWorkspace] = useState<Workspace | null>(null);
  const [hasCopied, setHasCopied] = useState(false);

  const [codeInput, setCodeInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const handleCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!teacherName.trim()) {
      setCreateError("Nama guru wajib diisi.");
      return;
    }
    setIsCreating(true);
    setCreateError(null);
    try {
      setCreatedWorkspace(await createWorkspace(teacherName));
    } catch (error) {
      setCreateError(errorMessage(error, "Gagal membuat kode baru."));
    } finally {
      setIsCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!createdWorkspace) {
      return;
    }
    const ok = await copyToClipboard(createdWorkspace.code);
    if (ok) {
      setHasCopied(true);
      toast.success("Kode berhasil disalin");
    } else {
      toast.error("Gagal menyalin. Salin kode secara manual.");
    }
  };

  const handleJoin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = codeInput.trim();
    if (!code) {
      setJoinError("Kode guru wajib diisi.");
      return;
    }
    setIsVerifying(true);
    setJoinError(null);
    try {
      const workspace = await verifyWorkspace(code);
      onEnter(workspace);
    } catch (error) {
      if (isApiError(error) && error.status === 404) {
        setJoinError("Kode guru tidak ditemukan. Periksa kembali kode Anda.");
      } else {
        setJoinError(errorMessage(error, "Gagal memverifikasi kode."));
      }
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <Dialog open={open}>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        className="border border-slate-200 bg-white sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-slate-900">
            Ruang Kerja Guru
          </DialogTitle>
          <DialogDescription>
            Buat kode baru atau masukkan kode yang sudah Anda miliki untuk mulai
            menggunakan aplikasi.
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value === "join" ? "join" : "create")}
          className="gap-4"
        >
          <TabsList className="grid w-full grid-cols-2 border border-slate-200 bg-slate-100 p-1 group-data-horizontal/tabs:h-10">
            <TabsTrigger
              value="create"
              className="text-slate-600 data-active:bg-white data-active:text-slate-900"
            >
              Buat Kode Baru
            </TabsTrigger>
            <TabsTrigger
              value="join"
              className="text-slate-600 data-active:bg-white data-active:text-slate-900"
            >
              Sudah Punya Kode
            </TabsTrigger>
          </TabsList>

          <TabsContent value="create" className="space-y-4">
            {createdWorkspace ? (
              <div className="space-y-4">
                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4 text-center">
                  <p className="text-xs text-slate-500">
                    Kode ruang kerja untuk {createdWorkspace.name || "Anda"}
                  </p>
                  <p className="font-mono text-3xl font-bold tracking-wider text-slate-900 tabular-nums">
                    {createdWorkspace.code}
                  </p>
                  <p className="text-xs text-slate-500">
                    Simpan kode ini. Anda membutuhkannya untuk masuk dari perangkat lain.
                  </p>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 w-full border-slate-200 bg-white sm:flex-1"
                    onClick={() => void handleCopy()}
                  >
                    {hasCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    Salin Kode
                  </Button>
                  <Button
                    type="button"
                    className="h-10 w-full bg-emerald-600 text-white hover:bg-emerald-700 sm:flex-1"
                    onClick={() => onEnter(createdWorkspace)}
                  >
                    Mulai Gunakan Aplikasi
                  </Button>
                </div>
              </div>
            ) : (
              <form onSubmit={(event) => void handleCreate(event)} className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="teacher-name">Nama Guru</Label>
                  <Input
                    id="teacher-name"
                    value={teacherName}
                    onChange={(event) => setTeacherName(event.target.value)}
                    placeholder="Contoh: Adel"
                    autoComplete="name"
                    maxLength={80}
                    className="h-10"
                    disabled={isCreating}
                  />
                </div>
                {createError ? (
                  <p role="alert" className="text-sm text-red-700">
                    {createError}
                  </p>
                ) : null}
                <Button
                  type="submit"
                  className="h-10 w-full bg-emerald-600 text-white hover:bg-emerald-700"
                  disabled={isCreating}
                >
                  {isCreating ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
                  Buat Kode
                </Button>
              </form>
            )}
          </TabsContent>

          <TabsContent value="join">
            <form onSubmit={(event) => void handleJoin(event)} className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="teacher-code">Kode Guru</Label>
                <Input
                  id="teacher-code"
                  value={codeInput}
                  onChange={(event) => setCodeInput(event.target.value.toUpperCase())}
                  placeholder="ADEL-492A"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={32}
                  className="h-10 font-mono tabular-nums"
                  disabled={isVerifying}
                />
              </div>
              {joinError ? (
                <p role="alert" className="text-sm text-red-700">
                  {joinError}
                </p>
              ) : null}
              <Button
                type="submit"
                className="h-10 w-full bg-emerald-600 text-white hover:bg-emerald-700"
                disabled={isVerifying}
              >
                {isVerifying ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
                Masuk
              </Button>
            </form>
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
