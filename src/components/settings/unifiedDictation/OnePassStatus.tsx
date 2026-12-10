// Fork-only: one status line for Unified dictation, with an icon and text
// (never color alone). useOnePassReason reads the engine's own eligibility
// check and managed STT resolution, so the page and the dictation path cannot
// disagree.
import { useTranslation } from "react-i18next";
import { useSettingsStore } from "../../../stores/settingsStore";
import { AlertTriangle, CheckCircle2 } from "../../icons";
import { fixTargetFor, statusReasonKey, type OnePassFixTarget } from "./onePassPresets";
import { useOnePassReason } from "./useOnePassReason";

const copy = "settingsPage.unifiedDictation.status";

export default function OnePassStatus({ onFix }: { onFix: (target: OnePassFixTarget) => void }) {
  const { t } = useTranslation();
  const reason = useOnePassReason();
  const last = useSettingsStore((state) => state.onePassLastResult);

  if (reason) {
    const target = fixTargetFor(reason);
    return (
      <div role="status" className="flex flex-wrap items-start gap-2 text-xs">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-solid" />
        <p className="min-w-0 flex-1 leading-relaxed text-primary">
          {t(`${copy}.inactive.${statusReasonKey(reason)}`)}
        </p>
        {target && (
          <button
            type="button"
            onClick={() => onFix(target)}
            className="font-medium text-brand-solid underline underline-offset-2"
          >
            {t(`${copy}.fix`)}
          </button>
        )}
      </div>
    );
  }
  const problem = last && last.outcome !== "ok" ? last : null;
  return (
    <div role="status" className="space-y-1 text-xs">
      <p className="flex items-start gap-2 leading-relaxed text-primary">
        <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-green-solid" />
        <span>{t(`${copy}.active`)}</span>
      </p>
      {problem && (
        <p className="flex items-start gap-2 leading-relaxed text-primary">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-solid" />
          <span>
            {t(problem.outcome === "fellBack" ? `${copy}.fellBack` : `${copy}.failed`, {
              code: problem.code ?? "ERROR",
              time: new Date(problem.at).toLocaleTimeString(),
            })}
          </span>
        </p>
      )}
    </div>
  );
}
