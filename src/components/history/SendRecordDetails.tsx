// Fork-only "What was sent": the fields of one record. Status pairs an icon
// with its text; numbers follow the UI locale. Nothing here leaves the device.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { SendRecord } from "../../types/electron";
import { formatBytes } from "../../utils/formatBytes";
import { AlertTriangle, CheckCircle2 } from "../icons";
import { Button } from "../ui/button";
import { splitSendRecordSections } from "./sendRecordSections";

export const copy = "controlPanel.history.whatWasSent";
export const LABEL_CLASS = "text-[10px] font-medium uppercase tracking-wider text-muted-foreground";
const PRE_CLASS =
  "mt-1 max-h-64 overflow-auto rounded-sm bg-muted/40 p-2 text-xs leading-relaxed whitespace-pre-wrap wrap-break-word text-foreground";
const SECTION_NAMES = new Set([
  "cleanup",
  "enhance",
  "appInstructions",
  "audio",
  "screenshot",
  "output",
  "context",
]);
const OUTCOMES = new Set(["ok", "failed", "fellBack", "cancelled", "noSpeech"]);
const EFFORT_LEVELS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className={LABEL_CLASS}>{label}</dt>
      <dd className="mt-0.5 text-xs wrap-break-word text-foreground">{children}</dd>
    </div>
  );
}

// The recording History still keeps; its container is sniffed by the player.
function SentAudio({ transcriptionId, label }: { transcriptionId: number; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const get = window.electronAPI?.getAudioBuffer;
    if (typeof get !== "function" || typeof URL.createObjectURL !== "function") return;
    let live = true;
    let made: string | null = null;
    get(transcriptionId).then(
      (buffer) => {
        if (!live || !buffer) return;
        made = URL.createObjectURL(new Blob([buffer]));
        setUrl(made);
      },
      // A recording that can't be read shows no player; the size line stays.
      () => {}
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [transcriptionId]);
  return url ? (
    <audio controls src={url} aria-label={label} className="mt-1 block w-full max-w-xs" />
  ) : null;
}

interface Props {
  record: SendRecord;
  transcriptionId: number;
  onOpenSettings?: (section?: string) => void;
  onDelete: () => void;
  deleting: boolean;
  deleteFailed: boolean;
}

export default function SendRecordDetails(props: Props) {
  const { record, transcriptionId, onOpenSettings, onDelete, deleting, deleteFailed } = props;
  const { t, i18n } = useTranslation();
  const locale = i18n?.language || undefined;
  const count = (value: number | null | undefined) =>
    value == null ? "-" : new Intl.NumberFormat(locale).format(value);
  const ms = (value: number | null) =>
    value === null
      ? "-"
      : new Intl.NumberFormat(locale, {
          style: "unit",
          unit: "millisecond",
          unitDisplay: "short",
        }).format(value);
  // Known levels read as the model picker shows them; anything else stays as sent.
  const effortLabel = (effort: string | null | undefined) =>
    !effort
      ? t("reasoning.effort.auto")
      : EFFORT_LEVELS.has(effort)
        ? t(`reasoning.effort.options.${effort}`)
        : effort;
  // The chosen effort, plus what the body carried when that differs. Older
  // records have no effortSent and show the choice alone.
  const chosen = effortLabel(record.effort);
  const effortText =
    record.effortSent === undefined || record.effortSent === record.effort
      ? chosen
      : record.effortSent === null
        ? record.effort
          ? t(`${copy}.effortNotSent`, { effort: chosen })
          : chosen
        : t(`${copy}.effortSent`, { effort: chosen, sent: effortLabel(record.effortSent) });
  const outcome = record.outcome && OUTCOMES.has(record.outcome) ? record.outcome : null;
  const sections = splitSendRecordSections(record);
  const sectionLabel = (name: string) =>
    SECTION_NAMES.has(name) ? t(`${copy}.sections.${name}`) : name;
  const icon = "mt-0.5 size-3.5 shrink-0";

  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        <Field label={t(`${copy}.model`)}>{record.model ?? "-"}</Field>
        <Field label={t(`${copy}.effort`)}>{effortText}</Field>
        <Field label={t(`${copy}.outcome`)}>
          {outcome ? (
            <span className="flex items-start gap-1.5">
              {outcome === "ok" ? (
                <CheckCircle2 aria-hidden className={`${icon} text-success`} />
              ) : (
                <AlertTriangle aria-hidden className={`${icon} text-warning`} />
              )}
              <span>
                {t(`${copy}.outcomes.${outcome}`)}
                {record.errorCode ? ` (${record.errorCode})` : ""}
              </span>
            </span>
          ) : (
            "-"
          )}
        </Field>
        <Field label={t(`${copy}.audio`)}>
          {record.audioBytes === null ? "-" : formatBytes(record.audioBytes)}
          {record.audioMime ? ` (${record.audioMime})` : ""}
          {record.hasStoredAudio ? (
            <SentAudio transcriptionId={transcriptionId} label={t(`${copy}.audio`)} />
          ) : (
            <span className="block text-muted-foreground">{t(`${copy}.audioNotKept`)}</span>
          )}
        </Field>
        <Field label={t(`${copy}.tokens`)}>
          {t(`${copy}.tokensValue`, {
            prompt: count(record.tokens?.promptTokens),
            completion: count(record.tokens?.completionTokens),
            total: count(record.tokens?.totalTokens),
          })}
        </Field>
        <Field label={t(`${copy}.timings`)}>
          {t(`${copy}.timingsValue`, {
            capture: ms(record.timings.captureMs),
            request: ms(record.timings.requestMs),
            total: ms(record.timings.totalMs),
          })}
        </Field>
      </dl>

      <div>
        <span className={LABEL_CLASS}>{t(`${copy}.screenshot`)}</span>
        {record.screenshotThumb ? (
          <img
            src={record.screenshotThumb}
            alt={t(`${copy}.screenshotAlt`)}
            className="mt-1 max-h-48 max-w-full rounded-sm border border-border/70"
          />
        ) : (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(record.hasScreenshot ? `${copy}.screenshotNotKept` : `${copy}.noScreenshot`)}
          </p>
        )}
      </div>

      <details>
        <summary className="cursor-pointer text-xs font-medium text-foreground">
          {t(`${copy}.systemPrompt`, { chars: record.systemPrompt.length })}
        </summary>
        <pre dir="auto" className={PRE_CLASS}>
          {record.systemPrompt}
        </pre>
      </details>

      <details>
        <summary className="cursor-pointer text-xs font-medium text-foreground">
          {t(`${copy}.messageText`, { chars: record.userText.length })}
        </summary>
        <pre dir="auto" className={PRE_CLASS}>
          {record.userText}
        </pre>
      </details>

      {sections.length > 0 && (
        <div>
          <span className={LABEL_CLASS}>{t(`${copy}.sectionsTitle`)}</span>
          <div className="mt-1 space-y-1">
            {sections.map((section, index) => (
              <details key={`${section.name}-${index}`}>
                <summary className="cursor-pointer text-xs text-foreground">
                  {sectionLabel(section.name)}{" "}
                  <span className="text-muted-foreground">
                    {t(`${copy}.chars`, { chars: section.text.length })}
                  </span>
                </summary>
                <pre dir="auto" className={PRE_CLASS}>
                  {section.text}
                </pre>
              </details>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {onOpenSettings && (
          <Button size="sm" variant="outline" onClick={() => onOpenSettings("dictationModel")}>
            {t(`${copy}.editPrompt`)}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDelete} disabled={deleting}>
          {t(`${copy}.deleteRecord`)}
        </Button>
      </div>
      {deleteFailed && (
        <p role="alert" className="flex items-start gap-1.5 text-xs text-foreground">
          <AlertTriangle aria-hidden className={`${icon} text-warning`} />
          <span>{t(`${copy}.deleteError`)}</span>
        </p>
      )}
    </div>
  );
}
