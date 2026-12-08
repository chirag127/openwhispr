import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useToast, type ToastActionConfig } from "./ui/useToast";
import {
  consumePasteSwap,
  pasteSwapActionKey,
  usePasteSwapStore,
  type PasteSwap,
} from "../stores/pasteSwapStore";
import { useSettingsStore } from "../stores/settingsStore";
import { isDictationPanelWindow } from "../utils/windowContext";
import { formatHotkeyLabel } from "../utils/hotkeys";
import type { PasteSwapRefusal } from "../types/electron";
import logger from "../utils/logger";

// Matches main's armed swap: after this the swap is stale anyway.
const PASTE_SWAP_TTL_MS = 15000;
const PREVIEW_CHARS = 200;

const REFUSAL_KEYS: Partial<Record<PasteSwapRefusal, string>> = {
  "multiline-terminal": "pasteSwap.notSwappable.multilineTerminal",
  "too-long": "pasteSwap.notSwappable.tooLong",
  "no-target": "pasteSwap.notSwappable.noTarget",
  "unsupported-platform": "pasteSwap.notSwappable.unsupportedPlatform",
  stale: "pasteSwap.notSwappable.stale",
  "focus-changed": "pasteSwap.notSwappable.focusChanged",
};

function preview(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > PREVIEW_CHARS ? `${flat.slice(0, PREVIEW_CHARS)}…` : flat;
}

/**
 * Fork-only: after a cleaned (or enhanced) paste, shows the speaker's raw words
 * with a one-click or hotkey swap to paste them instead, or a copy when the
 * target can't be swapped.
 */
export default function PasteSwapToastListener() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const seq = usePasteSwapStore((s) => s.seq);

  const copyAction = useCallback(
    (raw: string): ToastActionConfig => ({
      label: t("pasteSwap.copyRaw"),
      icon: "copy",
      dismissOnClick: false,
      feedback: {
        successLabel: t("pasteSwap.copied"),
        failureLabel: t("hooks.audioRecording.pastePermission.copyFailed"),
      },
      onClick: async () => {
        const result = await window.electronAPI?.writeClipboard?.(raw).catch(() => null);
        return result?.success === true;
      },
    }),
    [t]
  );

  const showSwapFailed = useCallback(
    (raw: string, reason?: string) =>
      toast({
        title:
          reason && REFUSAL_KEYS[reason as PasteSwapRefusal]
            ? t(REFUSAL_KEYS[reason as PasteSwapRefusal]!)
            : t("pasteSwap.swapFailed"),
        actions: [copyAction(raw)],
        duration: PASTE_SWAP_TTL_MS,
      }),
    [copyAction, t, toast]
  );

  const show = useCallback(
    async (swap: PasteSwap) => {
      const hotkey = useSettingsStore.getState().pasteSwapHotkey;
      const arm = window.electronAPI?.pasteSwapArm;
      // Main records each paste itself; arming again for the same paste is a no-op.
      const armed = arm
        ? await arm({ rawText: swap.raw, ttlMs: PASTE_SWAP_TTL_MS, hotkey }).catch((error) => {
            logger.warn("Paste swap arm failed", { error: (error as Error)?.message }, "pasteSwap");
            return null;
          })
        : null;
      if (isDictationPanelWindow()) {
        window.electronAPI?.showDictationPanel?.();
      }
      const refusalKey = armed?.reason ? REFUSAL_KEYS[armed.reason] : undefined;
      const hotkeyLabel = armed?.hotkeyRegistered ? formatHotkeyLabel(hotkey) : "";
      const secondary = refusalKey
        ? t(refusalKey)
        : hotkeyLabel
          ? t("pasteSwap.hotkeyHint", { hotkey: hotkeyLabel })
          : "";
      // After a swap the raw words are on screen, so the next toast offers the
      // cleaned text back.
      const present = (showing: "raw" | "cleaned") => {
        const actions: ToastActionConfig[] = [];
        if (armed?.success) {
          actions.push({
            label: t(pasteSwapActionKey(showing)),
            icon: "undo",
            onClick: async () => {
              const result = await window.electronAPI?.pasteSwapExecute?.().catch(() => null);
              if (!result?.success) showSwapFailed(swap.raw, result?.reason);
              else present(result.now);
            },
          });
        }
        actions.push(copyAction(swap.raw));
        toast({
          title: swap.enhanced ? t("pasteSwap.titleEnhanced") : t("pasteSwap.titleCleaned"),
          description: t("pasteSwap.rawPreview", { text: preview(swap.raw) }),
          ...(secondary ? { secondaryDescription: secondary } : {}),
          actions,
          duration: PASTE_SWAP_TTL_MS,
        });
      };
      present("cleaned");
    },
    [copyAction, showSwapFailed, t, toast]
  );

  useEffect(() => {
    if (seq === 0) return;
    // Draining first keeps a re-run of this effect from showing the same paste twice.
    const swap = consumePasteSwap();
    if (!swap || !useSettingsStore.getState().cleanupPasteSwapNotice) return;
    void show(swap);
  }, [seq, show]);

  // The swap hotkey runs in main; only a failure needs telling.
  useEffect(() => {
    if (!isDictationPanelWindow()) return undefined;
    return window.electronAPI?.onPasteSwapResult?.((result) => {
      if (result?.success) return;
      toast({
        title:
          result?.reason && REFUSAL_KEYS[result.reason as PasteSwapRefusal]
            ? t(REFUSAL_KEYS[result.reason as PasteSwapRefusal]!)
            : t("pasteSwap.swapFailed"),
        duration: 8000,
      });
    });
  }, [t, toast]);

  return null;
}
