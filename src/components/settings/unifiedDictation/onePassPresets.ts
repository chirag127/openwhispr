// Fork-only: Unified dictation model presets. The preset is derived from the
// saved model and effort, never stored, so it cannot drift from the real model.
// No store import, so this stays a pure, directly testable module; the store's
// DEFAULT_ONE_PASS_MODEL and DEFAULT_ONE_PASS_EFFORT must match "default".

export type OnePassPresetId = "default" | "hydrogenMedium" | "neonLow" | "neonMedium" | "custom";

export const ONE_PASS_PRESETS: ReadonlyArray<{
  id: Exclude<OnePassPresetId, "custom">;
  model: string;
  effort: string;
}> = [
  { id: "default", model: "dictation", effort: "low" },
  { id: "hydrogenMedium", model: "gemini-4-hydrogen", effort: "medium" },
  { id: "neonLow", model: "gemini-4-neon", effort: "low" },
  { id: "neonMedium", model: "gemini-4-neon", effort: "medium" },
];

export const ONE_PASS_PRESET_IDS: readonly OnePassPresetId[] = [
  ...ONE_PASS_PRESETS.map(({ id }) => id),
  "custom",
];

export function presetFor(model: string, effort: string): OnePassPresetId {
  const trimmed = model.trim();
  return (
    ONE_PASS_PRESETS.find((preset) => preset.model === trimmed && preset.effort === effort)?.id ??
    "custom"
  );
}

export function presetValues(id: OnePassPresetId): { model: string; effort: string } | null {
  return ONE_PASS_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** The host the one-pass request goes to, for the "what is sent" note. */
export function endpointHost(baseUrl: string | null | undefined): string {
  if (!baseUrl || !baseUrl.trim()) return "";
  try {
    return new URL(baseUrl.trim()).host;
  } catch {
    return baseUrl.trim();
  }
}

// Status reasons from onePassIneligibleReason that the page can show, and
// where "Fix" leads: Speech to Text > Dictation (its fallback fold open) or
// Language Model > Dictation Cleanup.
export type OnePassFixTarget = { kind: "speechToText" } | { kind: "cleanup" } | null;

const STT_REASONS = new Set([
  "localStt",
  "openwhisprStt",
  "streamingStt",
  "managedTranscription",
  "policyTranscription",
]);
const CLEANUP_REASONS = new Set(["managedCleanup", "policyLlm", "cleanupNotCustom", "noEndpoint"]);

export const ONE_PASS_STATUS_REASONS: readonly string[] = [
  ...STT_REASONS,
  ...CLEANUP_REASONS,
  "policyLoading",
  "noModel",
  "other",
];

/** The i18n reason key for a status reason; anything unknown reads as "other". */
export function statusReasonKey(reason: string): string {
  return ONE_PASS_STATUS_REASONS.includes(reason) ? reason : "other";
}

export function fixTargetFor(reason: string): OnePassFixTarget {
  if (STT_REASONS.has(reason)) return { kind: "speechToText" };
  if (CLEANUP_REASONS.has(reason)) return { kind: "cleanup" };
  return null;
}
