// Fork-only: one status line for Unified dictation, with an icon and text
// (never color alone). Reads the engine's own eligibility check, so the page
// and the dictation path cannot disagree.
import { useTranslation } from "react-i18next";
import { onePassIneligibleReason } from "../../../helpers/onePassDictation.js";
import { usePolicySnapshot } from "../../../hooks/usePolicy";
import { useManagedScopeResolution } from "../../../stores/enterpriseIdentityStore";
import {
  isModeAllowedByPolicy,
  isPolicySettled,
  isProviderAllowedByPolicy,
} from "../../../stores/policyRules";
import { useSettingsStore } from "../../../stores/settingsStore";
import { AlertTriangle, CheckCircle2 } from "../../icons";
import { fixTargetFor, statusReasonKey, type OnePassFixTarget } from "./onePassPresets";

const copy = "settingsPage.unifiedDictation.status";

export default function OnePassStatus({ onFix }: { onFix: (target: OnePassFixTarget) => void }) {
  const { t } = useTranslation();
  const settings = useSettingsStore();
  const policy = usePolicySnapshot();
  const cleanupKind = useManagedScopeResolution(
    "dictationCleanup",
    settings.enterpriseSetupMode
  ).kind;
  const transcriptionKind = useManagedScopeResolution(
    "transcription",
    settings.enterpriseTranscriptionSetupMode
  ).kind;
  const reason = !isPolicySettled(policy)
    ? "policyLoading"
    : onePassIneligibleReason({
        settings,
        managedTranscription: transcriptionKind === "manual" ? null : transcriptionKind,
        managedCleanupKind: cleanupKind,
        policy: {
          llmProvidersAllowed: isModeAllowedByPolicy(policy, "llm", "providers"),
          customProviderAllowed: isProviderAllowedByPolicy(policy, "llm", "custom"),
          transcriptionProvidersAllowed: isModeAllowedByPolicy(
            policy,
            "transcription",
            "providers"
          ),
        },
        // The page has no recording; size gates apply per dictation.
        audioBytes: 1,
      });
  const last = settings.onePassLastResult;

  if (reason) {
    const key = statusReasonKey(reason);
    const target = fixTargetFor(reason);
    return (
      <div role="status" className="flex flex-wrap items-start gap-2 text-xs">
        <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <p className="min-w-0 flex-1 leading-relaxed text-foreground">
          {t(`${copy}.inactive.${key}`)}
        </p>
        {target && (
          <button
            type="button"
            onClick={() => onFix(target)}
            className="font-medium text-primary underline underline-offset-2"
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
      <p className="flex items-start gap-2 leading-relaxed text-foreground">
        <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
        <span>{t(`${copy}.active`)}</span>
      </p>
      {problem && (
        <p className="flex items-start gap-2 leading-relaxed text-foreground">
          <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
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
