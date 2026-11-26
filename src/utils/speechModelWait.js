const IDENTITY_FIELDS = ["model", "artifact", "backend", "runtime", "build"];
const MAX_SAMPLES = 5;
const MAX_IDENTITIES = 64;
export const WAIT_STORAGE_KEY = "speechModelWaitV1";
export const WAIT_CHANGED_EVENT = "speech-model-wait-changed";

function validIdentity(value) {
  return value && IDENTITY_FIELDS.every((key) =>
    typeof value[key] === "string" && value[key].length > 0 && value[key].length <= 256
  ) && ["offline", "online"].includes(value.runtime);
}

function cleanSample(value) {
  if (!validIdentity(value) || !["batch", "streaming"].includes(value.mode) ||
      !Number.isFinite(value.waitMs) || value.waitMs < 0 ||
      !Number.isFinite(value.durationMs) || value.durationMs <= 0) return null;
  return {
    ...Object.fromEntries(IDENTITY_FIELDS.map((key) => [key, value[key]])),
    mode: value.mode,
    waitMs: value.waitMs,
    durationMs: value.durationMs,
  };
}

const sameIdentity = (a, b) => IDENTITY_FIELDS.every((key) => a[key] === b[key]);

export function appendWaitSample(history, value) {
  const sample = cleanSample(value);
  const clean = Array.isArray(history) ? history.map(cleanSample).filter(Boolean) : [];
  if (!sample) return clean;
  const others = clean.filter((entry) => !sameIdentity(entry, sample));
  const matching = clean.filter((entry) => sameIdentity(entry, sample)).slice(-(MAX_SAMPLES - 1));
  return [...others, ...matching, sample].slice(-MAX_SAMPLES * MAX_IDENTITIES);
}

export function summarizeWaitSamples(history, identity) {
  if (!validIdentity(identity) || !Array.isArray(history)) return null;
  const samples = history.map(cleanSample).filter((entry) => entry && sameIdentity(entry, identity)).slice(-MAX_SAMPLES);
  if (!samples.length) return null;
  const waits = samples.map((entry) => entry.waitMs).sort((a, b) => a - b);
  const middle = Math.floor(waits.length / 2);
  return {
    waitMs: waits.length % 2 ? waits[middle] : (waits[middle - 1] + waits[middle]) / 2,
    count: samples.length,
    minDurationMs: Math.min(...samples.map((entry) => entry.durationMs)),
    maxDurationMs: Math.max(...samples.map((entry) => entry.durationMs)),
    mode: samples.every((entry) => entry.mode === samples[0].mode) ? samples[0].mode : "mixed",
  };
}

export function readWaitHistory(storage = globalThis.localStorage) {
  try {
    const value = JSON.parse(storage?.getItem(WAIT_STORAGE_KEY) || "[]");
    return Array.isArray(value) ? value.slice(-MAX_SAMPLES * MAX_IDENTITIES).map(cleanSample).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function recordWaitSample(value, storage = globalThis.localStorage) {
  if (!cleanSample(value)) return false;
  try {
    if (!storage) return false;
    storage.setItem(WAIT_STORAGE_KEY, JSON.stringify(appendWaitSample(readWaitHistory(storage), value)));
    globalThis.window?.dispatchEvent?.(new Event(WAIT_CHANGED_EVENT));
    return true;
  } catch {
    // Timing history must never stop a dictation when local storage is unavailable.
    return false;
  }
}
