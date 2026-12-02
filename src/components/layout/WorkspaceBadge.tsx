import { useState } from "react";
import { Copy, KeyRound, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { copyToClipboard } from "@/lib/workspace";

interface WorkspaceBadgeProps {
  teacherCode: string;
  teacherName: string;
  onSwitchWorkspace: () => void;
}

export function WorkspaceBadge({
  teacherCode,
  teacherName,
  onSwitchWorkspace,
}: WorkspaceBadgeProps) {
  const [open, setOpen] = useState(false);

  const handleCopy = async () => {
    const ok = await copyToClipboard(teacherCode);
    if (ok) {
      toast.success("Kode berhasil disalin");
    } else {
      toast.error("Gagal menyalin. Salin kode secara manual.");
    }
  };

  const handleSwitch = () => {
    setOpen(false);
    onSwitchWorkspace();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-xs font-semibold whitespace-nowrap text-slate-900 tabular-nums transition-colors hover:bg-slate-50 focus-visible:ring-3 focus-visible:ring-emerald-600/40 focus-visible:outline-none"
        aria-label={`Kode ruang kerja aktif ${teacherCode}`}
      >
        <KeyRound className="size-3.5 text-emerald-600" aria-hidden="true" />
        {teacherCode}
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="border border-slate-200 bg-white sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-slate-900">
              Ruang Kerja Aktif
            </DialogTitle>
            <DialogDescription>
              {teacherName ? `Guru: ${teacherName}` : "Kode ruang kerja Anda"}
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center">
            <p className="font-mono text-2xl font-bold tracking-wider text-slate-900 tabular-nums">
              {teacherCode}
            </p>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="button"
              variant="outline"
              className="h-10 w-full border-slate-200 bg-white sm:flex-1"
              onClick={() => void handleCopy()}
            >
              <Copy aria-hidden="true" />
              Salin Kode
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-10 w-full border-slate-200 bg-white text-red-700 hover:bg-red-50 sm:flex-1"
              onClick={handleSwitch}
            >
              <LogOut aria-hidden="true" />
              Keluar / Ganti Kode
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
