import { useState, type FormEvent } from "react";
import { Check, Copy, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { BrandLogo } from "@/components/layout/BrandLogo";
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
  const [registrationPin, setRegistrationPin] = useState("");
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
      setCreatedWorkspace(await createWorkspace(teacherName, registrationPin));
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
        className="border border-border bg-card sm:max-w-md"
      >
        <DialogHeader className="space-y-3">
          <div className="flex items-center gap-2.5">
            <BrandLogo className="size-9 shrink-0" />
            <div className="min-w-0 text-left">
              <p className="text-base font-bold tracking-tight text-foreground">
                Ruang Koreksi
              </p>
              <p className="text-xs text-muted-foreground">
                Koreksi lembar jawaban, lebih cepat
              </p>
            </div>
          </div>
          <div className="space-y-1">
            <DialogTitle className="text-base font-semibold text-foreground">
              Masuk ke Ruang Kerja Guru
            </DialogTitle>
            <DialogDescription>
              Buat kode baru atau masukkan kode yang sudah Anda miliki untuk mulai
              menggunakan Ruang Koreksi.
            </DialogDescription>
          </div>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value === "join" ? "join" : "create")}
          className="gap-4"
        >
          <TabsList className="grid w-full grid-cols-2 border border-border bg-secondary p-1 group-data-horizontal/tabs:h-10">
            <TabsTrigger
              value="create"
              className="text-muted-foreground data-active:bg-card data-active:text-foreground"
            >
              Buat Kode Baru
            </TabsTrigger>
            <TabsTrigger
              value="join"
              className="text-muted-foreground data-active:bg-card data-active:text-foreground"
            >
              Sudah Punya Kode
            </TabsTrigger>
          </TabsList>

          <TabsContent value="create" className="space-y-4">
            {createdWorkspace ? (
              <div className="space-y-4">
                <div className="space-y-2 rounded-lg border border-border bg-background p-4 text-center">
                  <p className="text-xs text-muted-foreground">
                    Kode ruang kerja untuk {createdWorkspace.name || "Anda"}
                  </p>
                  <p className="font-mono text-3xl font-bold tracking-wider text-foreground tabular-nums">
                    {createdWorkspace.code}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Simpan kode ini. Anda membutuhkannya untuk masuk dari perangkat lain.
                  </p>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 w-full border-border bg-card sm:flex-1 hover:bg-secondary"
                    onClick={() => void handleCopy()}
                  >
                    {hasCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                    Salin Kode
                  </Button>
                  <Button
                    type="button"
                    className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90 sm:flex-1"
                    onClick={() => onEnter(createdWorkspace)}
                  >
                    Mulai Gunakan Ruang Koreksi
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
                    className="h-10 border-border bg-card"
                    disabled={isCreating}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="registration-pin">Kode Undangan</Label>
                  <Input
                    id="registration-pin"
                    type="password"
                    value={registrationPin}
                    onChange={(event) => setRegistrationPin(event.target.value)}
                    placeholder="Masukkan kode undangan dari admin"
                    autoComplete="off"
                    maxLength={64}
                    className="h-10 border-border bg-card font-mono"
                    disabled={isCreating}
                  />
                </div>
                {createError ? (
                  <p role="alert" className="text-sm text-status-bad">
                    {createError}
                  </p>
                ) : null}
                <Button
                  type="submit"
                  className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90"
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
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  maxLength={32}
                  className="h-10 border-border bg-card font-mono tabular-nums"
                  disabled={isVerifying}
                />
              </div>
              {joinError ? (
                <p role="alert" className="text-sm text-status-bad">
                  {joinError}
                </p>
              ) : null}
              <Button
                type="submit"
                className="h-10 w-full bg-primary text-primary-foreground hover:bg-primary/90"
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
