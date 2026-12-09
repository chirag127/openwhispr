// Fork-only "Unified dictation": the Last request group. A collapsed inline
// "What was sent" for the newest record, and the "Keep a local copy" switch.
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../../stores/settingsStore";
import SendRecordInspector from "../../history/SendRecordInspector";
import { ChevronDown } from "../../icons";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../../ui/SettingsSection";
import { Toggle } from "../../ui/toggle";

const copy = "settingsPage.unifiedDictation.lastRequest";

type Latest = { kind: "loading" } | { kind: "none" } | { kind: "id"; id: number };

export default function OnePassLastRequest() {
  const { t } = useTranslation();
  const keep = useSettingsStore((s) => s.onePassKeepSendRecords);
  const setKeep = useSettingsStore((s) => s.setOnePassKeepSendRecords);
  const [open, setOpen] = useState(false);
  const [latest, setLatest] = useState<Latest>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const get = window.electronAPI?.getLatestSendRecordId;
    if (typeof get !== "function") {
      setLatest({ kind: "none" });
      return;
    }
    let live = true;
    setLatest({ kind: "loading" });
    get().then(
      (id) => live && setLatest(typeof id === "number" ? { kind: "id", id } : { kind: "none" }),
      () => live && setLatest({ kind: "none" })
    );
    return () => {
      live = false;
    };
  }, [open, attempt]);

  return (
    <SettingsPanel>
      <SettingsPanelRow>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-2 text-start text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <span className="flex-1">{t("controlPanel.history.whatWasSent.title")}</span>
          <ChevronDown aria-hidden className={open ? "size-4 rotate-180" : "size-4"} />
        </button>
        <div id={panelId} hidden={!open} className="mt-3">
          {open && latest.kind === "none" && (
            <p className="text-xs text-muted-foreground">{t(`${copy}.empty`)}</p>
          )}
          {open && latest.kind === "id" && (
            <SendRecordInspector
              bare
              transcriptionId={latest.id}
              onDeleted={() => setAttempt((n) => n + 1)}
            />
          )}
        </div>
      </SettingsPanelRow>
      <SettingsPanelRow>
        <SettingsRow label={t(`${copy}.keepLocal`)} description={t(`${copy}.keepLocalDescription`)}>
          <Toggle ariaLabel={t(`${copy}.keepLocal`)} checked={keep} onChange={setKeep} />
        </SettingsRow>
      </SettingsPanelRow>
    </SettingsPanel>
  );
}
