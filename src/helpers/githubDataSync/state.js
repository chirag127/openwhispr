// Fork-only: GitHub data sync state in userData/github-data-sync/state.json.
// Holds no secrets: a random device id, ids and hashes, and the last result.

const fs = require("fs");
const path = require("path");
const { randomUUID } = require("crypto");

const KINDS = ["transcriptions", "dictionary", "snippets", "notes"];

function emptyState() {
  return {
    schema: 1,
    deviceId: randomUUID(),
    exportedIds: { transcriptions: [], dictionary: [], snippets: [], notes: [] },
    // The account scope exportedIds were read under; deletions are derived only
    // within one scope, so an account switch never reads as deleting rows.
    exportedScope: null,
    settingsMeta: {},
    envMeta: {},
    lastResult: null,
    config: null,
  };
}

function objectOr(value, fallback) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
}

/** Reads state.json; a missing or unreadable file gives a fresh state. */
function loadState(dir) {
  const base = emptyState();
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
  } catch {
    return base;
  }
  if (!parsed || typeof parsed !== "object") return base;
  const exportedIds = {};
  for (const kind of KINDS) {
    const ids = parsed.exportedIds?.[kind];
    exportedIds[kind] = Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  }
  return {
    schema: 1,
    deviceId:
      typeof parsed.deviceId === "string" && parsed.deviceId ? parsed.deviceId : base.deviceId,
    exportedIds,
    exportedScope: typeof parsed.exportedScope === "string" ? parsed.exportedScope : null,
    settingsMeta: objectOr(parsed.settingsMeta, {}),
    envMeta: objectOr(parsed.envMeta, {}),
    lastResult: objectOr(parsed.lastResult, null),
    config: objectOr(parsed.config, null),
  };
}

/** Atomic write: a temp file renamed over state.json. */
function saveState(dir, state) {
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "state.json");
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, target);
}

module.exports = { loadState, saveState, emptyState };
