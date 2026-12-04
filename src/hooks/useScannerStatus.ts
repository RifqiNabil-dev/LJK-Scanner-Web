import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { getScannerStatus, isServerOfflineError } from "@/lib/api";
import type { ScannerEngine } from "@/types/omr";

export interface ScannerMeta {
  engine_used?: ScannerEngine;
  is_fallback?: boolean;
}

export interface ScannerStatusController {
  isChecking: boolean;
  isOffline: boolean;
  isFallback: boolean;
  activeEngine: ScannerEngine | null;
  statusMessage: string;
  fallbackConsentAccepted: boolean;
  isFallbackDialogDismissed: boolean;
  checkStatus: (options?: { notifyRecovery?: boolean }) => Promise<void>;
  acceptFallbackConsent: () => void;
  dismissFallbackDialog: () => void;
  reopenFallbackDialog: () => void;
  reportServerOffline: () => void;
  reportScanResult: (meta: ScannerMeta, contextLabel?: string) => void;
}

export function useScannerStatus(): ScannerStatusController {
  const [isChecking, setIsChecking] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [isFallback, setIsFallback] = useState(false);
  const [activeEngine, setActiveEngine] = useState<ScannerEngine | null>(null);
  const [statusMessage, setStatusMessage] = useState("");
  const [fallbackConsentAccepted, setFallbackConsentAccepted] = useState(false);
  const [isFallbackDialogDismissed, setIsFallbackDialogDismissed] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const isFallbackRef = useRef(false);
  const isOfflineRef = useRef(false);

  const checkStatus = useCallback(
    async (options?: { notifyRecovery?: boolean }) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setIsChecking(true);
      try {
        const data = await getScannerStatus(controller.signal);
        if (controller.signal.aborted) {
          return;
        }
        const wasOffline = isOfflineRef.current;
        const nextFallback = Boolean(data.is_fallback);

        isOfflineRef.current = false;
        isFallbackRef.current = nextFallback;

        setIsOffline(false);
        setActiveEngine(data.active_engine);
        setIsFallback(nextFallback);
        setStatusMessage(data.message || "");

        if (nextFallback) {
          setIsFallbackDialogDismissed(false);
        }

        if (options?.notifyRecovery && wasOffline) {
          toast.success("Koneksi ke server pemindai kembali aktif.");
        }
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        if (isServerOfflineError(err) || err instanceof Error) {
          isOfflineRef.current = true;
          setIsOffline(true);
        }
      } finally {
        if (abortRef.current === controller) {
          setIsChecking(false);
        }
      }
    },
    []
  );

  const acceptFallbackConsent = useCallback(() => {
    setFallbackConsentAccepted(true);
    setIsFallbackDialogDismissed(false);
  }, []);

  const dismissFallbackDialog = useCallback(() => {
    setIsFallbackDialogDismissed(true);
  }, []);

  const reopenFallbackDialog = useCallback(() => {
    setIsFallbackDialogDismissed(false);
  }, []);

  const reportServerOffline = useCallback(() => {
    isOfflineRef.current = true;
    setIsOffline(true);
  }, []);

  const reportScanResult = useCallback(
    (meta: ScannerMeta, contextLabel = "Lembar ini") => {
      isOfflineRef.current = false;
      setIsOffline(false);

      if (meta.is_fallback === true) {
        const wasFallback = isFallbackRef.current;
        isFallbackRef.current = true;
        setIsFallback(true);
        setActiveEngine(meta.engine_used ?? "ai_studio");
        setFallbackConsentAccepted(true);
        setIsFallbackDialogDismissed(false);

        if (!wasFallback) {
          toast.warning(
            `${contextLabel} diproses dengan model cadangan AI Studio — periksa kembali hasil bacaan tulisan tangan.`
          );
        }
      } else if (meta.is_fallback === false) {
        isFallbackRef.current = false;
        setIsFallback(false);
        if (meta.engine_used) {
          setActiveEngine(meta.engine_used);
        }
      }
    },
    []
  );

  return {
    isChecking,
    isOffline,
    isFallback,
    activeEngine,
    statusMessage,
    fallbackConsentAccepted,
    isFallbackDialogDismissed,
    checkStatus,
    acceptFallbackConsent,
    dismissFallbackDialog,
    reopenFallbackDialog,
    reportServerOffline,
    reportScanResult,
  };
}
