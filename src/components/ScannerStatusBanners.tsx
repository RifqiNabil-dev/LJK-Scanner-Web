import { AlertTriangle, RefreshCw, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ScannerStatusController } from "@/hooks/useScannerStatus";

interface ScannerStatusBannersProps {
  scanner: ScannerStatusController;
  showFallbackWarning: boolean;
  onRetryReconnect?: () => void;
}

export function ScannerStatusBanners({
  scanner,
  showFallbackWarning,
  onRetryReconnect,
}: ScannerStatusBannersProps) {
  const shouldShowFallbackDialog =
    showFallbackWarning &&
    !scanner.isOffline &&
    scanner.isFallback &&
    !scanner.fallbackConsentAccepted &&
    !scanner.isFallbackDialogDismissed;

  const handleRetry = () => {
    void scanner.checkStatus({ notifyRecovery: true });
    onRetryReconnect?.();
  };

  return (
    <>
      {scanner.isOffline ? (
        <div
          role="alert"
          className="flex flex-col justify-between gap-3 rounded-lg border border-status-bad/30 bg-status-bad-bg p-4 text-status-bad sm:flex-row sm:items-center"
        >
          <div className="flex items-start gap-3">
            <WifiOff
              className="mt-0.5 size-4 shrink-0 text-status-bad"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <p className="text-sm font-semibold">Server Pemindai Sedang Offline</p>
              <p className="text-sm opacity-90">
                Server pemindai sedang offline (kemungkinan gangguan listrik atau jaringan di server). Silakan coba beberapa saat lagi.
              </p>
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRetry}
            disabled={scanner.isChecking}
            className="shrink-0 gap-1.5 self-start border-status-bad/30 bg-card text-status-bad hover:bg-status-bad-bg sm:self-center"
          >
            <RefreshCw
              className={scanner.isChecking ? "size-3.5 animate-spin" : "size-3.5"}
              aria-hidden="true"
            />
            {scanner.isChecking ? "Menghubungkan..." : "Coba Hubungkan Ulang"}
          </Button>
        </div>
      ) : null}

      {!scanner.isOffline && showFallbackWarning && scanner.isFallback ? (
        <div
          role="status"
          className="flex flex-col justify-between gap-2.5 rounded-lg border border-amber-500/40 bg-amber-50 px-3.5 py-3 text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center"
        >
          <p className="text-sm font-medium leading-snug">
            ⚠️ Model Cadangan Aktif — Periksa kembali hasil bacaan tulisan tangan.
          </p>
          {!scanner.fallbackConsentAccepted ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={scanner.reopenFallbackDialog}
              className="h-8 shrink-0 self-start border-amber-600/40 bg-card text-xs text-amber-950 hover:bg-amber-100 dark:border-amber-500/40 dark:text-amber-200 dark:hover:bg-amber-900/40 sm:self-center"
            >
              Konfirmasi Lanjut
            </Button>
          ) : null}
        </div>
      ) : null}

      <Dialog
        open={shouldShowFallbackDialog}
        onOpenChange={(open) => {
          if (!open) {
            scanner.dismissFallbackDialog();
          }
        }}
      >
        <DialogContent className="border border-border bg-card sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-foreground">
              <AlertTriangle
                className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
              <span>Model Cadangan (AI Studio) Aktif</span>
            </DialogTitle>
            <DialogDescription className="pt-1 text-sm leading-relaxed text-muted-foreground">
              Sesi Gemini App sedang terputus, pemindaian akan menggunakan model cadangan (AI Studio) yang akurasi tulisan tangannya lebih rendah. Tetap lanjutkan?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-2">
            <Button
              type="button"
              variant="outline"
              onClick={scanner.dismissFallbackDialog}
              className="border-border bg-card text-foreground hover:bg-secondary"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={scanner.acceptFallbackConsent}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
            >
              Tetap Lanjutkan
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
