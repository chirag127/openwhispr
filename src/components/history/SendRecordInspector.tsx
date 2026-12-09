// Fork-only "What was sent": the local record of one one-pass dictation request,
// shown inline under its History row. Nothing here leaves the device.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SendRecord } from "../../types/electron";
import { AlertTriangle, Loader2 } from "../icons";
import { Button } from "../ui/button";
import SendRecordDetails, { copy, LABEL_CLASS } from "./SendRecordDetails";

type State =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "empty" }
  | { kind: "ready"; record: SendRecord };

interface Props {
  transcriptionId: number;
  onOpenSettings?: (section?: string) => void;
  onDeleted?: () => void;
  /** Skips the title row when a surrounding control already names it. */
  bare?: boolean;
}

export default function SendRecordInspector({
  transcriptionId,
  onOpenSettings,
  onDeleted,
  bare = false,
}: Props) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [deleteFailed, setDeleteFailed] = useState(false);

  useEffect(() => {
    const get = window.electronAPI?.getSendRecord;
    if (!get) {
      setState({ kind: "error" });
      return;
    }
    let live = true;
    setState({ kind: "loading" });
    get(transcriptionId).then(
      (record) => live && setState(record ? { kind: "ready", record } : { kind: "empty" }),
      () => live && setState({ kind: "error" })
    );
    return () => {
      live = false;
    };
  }, [transcriptionId, attempt]);

  const remove = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteFailed(false);
    const result = await Promise.resolve(
      window.electronAPI?.deleteSendRecord?.(transcriptionId)
    ).catch(() => null);
    setDeleting(false);
    if (result?.success) {
      setState({ kind: "empty" });
      onDeleted?.();
    } else {
      setDeleteFailed(true);
    }
  };

  return (
    <section
      aria-label={t(`${copy}.title`)}
      className={bare ? "space-y-3" : "mt-2 space-y-3 border-t border-border/70 pt-2"}
    >
      {!bare && (
        <div className="flex items-center justify-between gap-2">
          <span className={LABEL_CLASS}>{t(`${copy}.title`)}</span>
          <span className="text-[10px] text-muted-foreground">{t(`${copy}.localOnly`)}</span>
        </div>
      )}
      {state.kind === "loading" && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <Loader2 size={12} className="animate-spin" />
          {t(`${copy}.loading`)}
        </p>
      )}
      {state.kind === "error" && (
        <div className="flex items-center gap-2 text-xs text-foreground" role="alert">
          <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-warning" />
          <span>{t(`${copy}.loadError`)}</span>
          <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
            {t("common.retry")}
          </Button>
        </div>
      )}
      {state.kind === "empty" && (
        <p className="text-xs text-muted-foreground">{t(`${copy}.empty`)}</p>
      )}
      {state.kind === "ready" && (
        <SendRecordDetails
          record={state.record}
          transcriptionId={transcriptionId}
          onOpenSettings={onOpenSettings}
          onDelete={remove}
          deleting={deleting}
          deleteFailed={deleteFailed}
        />
      )}
    </section>
  );
}
