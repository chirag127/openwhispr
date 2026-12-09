// Fork-only: why Unified dictation can't run with the current settings, or
// null. The status line and "Test with audio" share it, and it reads the same
// managed STT resolution and streaming check as the engine, so neither can
// disagree with the dictation path.
import { useShallow } from "zustand/react/shallow";
import { onePassIneligibleReason } from "../../../helpers/onePassDictation.js";
import { personalDictationStreams } from "../../../helpers/onePassStreaming.js";
import { usePolicySnapshot } from "../../../hooks/usePolicy";
import { getManagedTranscriptionResolution } from "../../../services/managedTranscription";
import {
  useEnterpriseIdentityStore,
  useManagedScopeResolution,
} from "../../../stores/enterpriseIdentityStore";
import {
  isModeAllowedByPolicy,
  isPolicySettled,
  isProviderAllowedByPolicy,
} from "../../../stores/policyRules";
import { useSettingsStore } from "../../../stores/settingsStore";

export function useOnePassReason() {
  const settings = useSettingsStore();
  const policy = usePolicySnapshot();
  const cleanupKind = useManagedScopeResolution(
    "dictationCleanup",
    settings.enterpriseSetupMode
  ).kind;
  // Subscriptions so the reason updates when managed STT state changes;
  // getManagedTranscriptionResolution below reads the exact engine outcome.
  useManagedScopeResolution("transcription", settings.enterpriseTranscriptionSetupMode);
  useEnterpriseIdentityStore(
    useShallow((state) => [state.accountId, state.workspaceId, state.authGeneration, state.config])
  );
  if (!isPolicySettled(policy)) return "policyLoading";
  return onePassIneligibleReason({
    settings,
    managedTranscription: getManagedTranscriptionResolution() ?? null,
    managedCleanupKind: cleanupKind,
    policy: {
      llmProvidersAllowed: isModeAllowedByPolicy(policy, "llm", "providers"),
      customProviderAllowed: isProviderAllowedByPolicy(policy, "llm", "custom"),
      transcriptionProvidersAllowed: isModeAllowedByPolicy(policy, "transcription", "providers"),
    },
    streaming: personalDictationStreams(settings),
    // The page has no recording; size gates apply per dictation.
    audioBytes: 1,
  });
}
