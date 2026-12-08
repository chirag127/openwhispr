// Fork-only: pure merge rules for GitHub data sync. Nothing here touches the
// database, git or the disk, so every rule is covered by node --test.
//
// Rules: rows are a union by stable client id; the remote never deletes a
// local row; a tombstone only stops a row from being re-imported or exported.

const crypto = require("crypto");

const TOMBSTONE_KINDS = ["transcriptions", "dictionary", "snippets"];

// SQLite writes "YYYY-MM-DD HH:MM:SS" in UTC with no zone; ISO strings carry one.
function toMillis(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value !== "string" || !value.trim()) return 0;
  let text = value.trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text)) {
    text = `${text.replace(" ", "T")}Z`;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? parsed : 0;
}

function hashValue(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex").slice(0, 16);
}

function foldKey(value) {
  return typeof value === "string" ? value.toLowerCase() : "";
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function byId(idField) {
  return (a, b) => (a[idField] < b[idField] ? -1 : a[idField] > b[idField] ? 1 : 0);
}

function validRows(rows, idField, textField) {
  const out = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== "object") continue;
    if (!isNonEmptyString(row[idField]) || !isNonEmptyString(row[textField])) continue;
    out.push(row);
  }
  return out;
}

function tombstoneTime(tombstones, id) {
  if (!tombstones || typeof tombstones !== "object") return 0;
  return Object.hasOwn(tombstones, id) ? toMillis(tombstones[id]) || 1 : 0;
}

/**
 * History: union by client_transcription_id. Local text wins for a shared id.
 * Remote-only rows are imported unless tombstoned; tombstoned rows leave the
 * export but stay in the local database.
 */
function mergeHistory({ local, remote, tombstones = {} }) {
  const idField = "client_transcription_id";
  const merged = new Map();
  const localIds = new Set();
  for (const row of validRows(local, idField, "text")) {
    localIds.add(row[idField]);
    merged.set(row[idField], row);
  }
  const toImport = [];
  for (const row of validRows(remote, idField, "text")) {
    const id = row[idField];
    if (merged.has(id)) continue;
    merged.set(id, row);
    if (!tombstoneTime(tombstones, id)) toImport.push(row);
  }
  const rows = [...merged.values()].filter((row) => !tombstoneTime(tombstones, row[idField]));
  return { rows: rows.sort(byId(idField)), toImport: toImport.sort(byId(idField)) };
}

function differs(a, b, fields) {
  return fields.some((field) => (a[field] ?? null) !== (b[field] ?? null));
}

// Newest updated_at wins a folded-key collision; a tie goes to the smaller id,
// so every device exports the same winner.
function beats(a, b, idField) {
  const ta = toMillis(a.updated_at);
  const tb = toMillis(b.updated_at);
  if (ta !== tb) return ta > tb;
  return a[idField] < b[idField];
}

/**
 * Dictionary words and snippets: union by client id, then one row per folded
 * key. The newer updated_at wins a shared id. A tombstone hides an older row
 * from the export and from import; a newer live row prunes the tombstone.
 */
function mergeKeyed({ local, remote, tombstones = {}, idField, keyField, fields }) {
  const localRows = validRows(local, idField, keyField);
  const candidates = new Map();
  const remoteOnly = new Set();
  const toUpdate = [];
  for (const row of localRows) candidates.set(row[idField], row);
  for (const row of validRows(remote, idField, keyField)) {
    const id = row[idField];
    const mine = candidates.get(id);
    if (!mine) {
      candidates.set(id, row);
      remoteOnly.add(id);
    } else if (toMillis(row.updated_at) > toMillis(mine.updated_at) && differs(row, mine, fields)) {
      candidates.set(id, row);
      toUpdate.push(row);
    }
  }

  const keptTombstones = {};
  for (const [id, deletedAt] of Object.entries(tombstones || {})) {
    const row = candidates.get(id);
    if (row && toMillis(row.updated_at) > tombstoneTime(tombstones, id)) continue;
    keptTombstones[id] = deletedAt;
    candidates.delete(id);
  }

  const winners = new Map();
  for (const row of candidates.values()) {
    const key = foldKey(row[keyField]);
    const current = winners.get(key);
    if (!current || beats(row, current, idField)) winners.set(key, row);
  }

  const localKeys = new Set(localRows.map((row) => foldKey(row[keyField])));
  const rows = [...winners.values()].sort(byId(idField));
  const toImport = rows.filter(
    (row) => remoteOnly.has(row[idField]) && !localKeys.has(foldKey(row[keyField]))
  );
  const updates = toUpdate.filter((row) => candidates.has(row[idField])).sort(byId(idField));
  return { rows, toImport, toUpdate: updates, tombstones: keptTombstones };
}

function mergeDictionary({ local, remote, tombstones }) {
  return mergeKeyed({
    local,
    remote,
    tombstones,
    idField: "client_dict_id",
    keyField: "word",
    fields: ["word", "source"],
  });
}

function mergeSnippets({ local, remote, tombstones }) {
  return mergeKeyed({
    local,
    remote,
    tombstones,
    idField: "client_snippet_id",
    keyField: "trigger",
    fields: ["trigger", "replacement"],
  });
}

/**
 * Notes are export-only: a union by id where the newer updated_at wins. A
 * tombstoned note leaves the export unless this device still has it with a
 * newer edit, which prunes the tombstone.
 */
function mergeNotes({ local, remote, tombstones = {} }) {
  const idField = "client_note_id";
  const merged = new Map();
  const localIds = new Set();
  for (const row of Array.isArray(local) ? local : []) {
    if (!row || !isNonEmptyString(row[idField])) continue;
    merged.set(row[idField], row);
    localIds.add(row[idField]);
  }
  for (const row of Array.isArray(remote) ? remote : []) {
    if (!row || !isNonEmptyString(row[idField])) continue;
    const mine = merged.get(row[idField]);
    if (!mine || toMillis(row.updated_at) > toMillis(mine.updated_at))
      merged.set(row[idField], row);
  }
  const keptTombstones = {};
  for (const [id, deletedAt] of Object.entries(tombstones || {})) {
    const row = merged.get(id);
    if (row && localIds.has(id) && toMillis(row.updated_at) > tombstoneTime(tombstones, id)) {
      continue;
    }
    keptTombstones[id] = deletedAt;
    merged.delete(id);
  }
  return { rows: [...merged.values()].sort(byId(idField)), tombstones: keptTombstones };
}

function iso(ms) {
  return new Date(ms).toISOString();
}

/**
 * Settings: per key, the newer updatedAt wins. A local value's time comes from
 * `meta`: when its hash changed since the last pass it is stamped `now`. A key
 * this device has never synced counts as time 0, so the remote wins the first
 * sync. `local` null (no fresh renderer snapshot) keeps the remote as is.
 * Local keys are never removed because the remote lacks them.
 */
function mergeSettings({ local, meta = {}, remote = {}, deviceId, now }) {
  const remoteEntries = {};
  for (const [key, entry] of Object.entries(remote || {})) {
    if (entry && typeof entry === "object" && typeof entry.value === "string") {
      remoteEntries[key] = entry;
    }
  }
  const merged = { ...remoteEntries };
  const nextMeta = { ...(meta || {}) };
  const toApply = {};
  if (!local || typeof local !== "object") {
    return { merged, meta: nextMeta, toApply };
  }
  for (const [key, value] of Object.entries(local)) {
    if (typeof value !== "string") continue;
    const hash = hashValue(value);
    const known = nextMeta[key];
    let localAt = 0;
    if (known && known.hash === hash) localAt = toMillis(known.updatedAt);
    else if (known) localAt = now;
    const theirs = remoteEntries[key];
    if (theirs && (localAt === 0 || toMillis(theirs.updatedAt) > localAt)) {
      merged[key] = theirs;
      nextMeta[key] = { hash: hashValue(theirs.value), updatedAt: theirs.updatedAt };
      if (theirs.value !== value) toApply[key] = theirs.value;
      continue;
    }
    const at = localAt || now;
    const updatedAt = iso(at);
    const sameAsMeta = known && known.hash === hash;
    merged[key] = {
      value,
      updatedAt: sameAsMeta && known.updatedAt ? known.updatedAt : updatedAt,
      deviceId: sameAsMeta && theirs?.value === value ? theirs.deviceId : deviceId,
    };
    nextMeta[key] = { hash, updatedAt: merged[key].updatedAt };
  }
  for (const [key, entry] of Object.entries(remoteEntries)) {
    if (Object.hasOwn(local, key)) continue;
    toApply[key] = entry.value;
    nextMeta[key] = { hash: hashValue(entry.value), updatedAt: entry.updatedAt };
  }
  return { merged, meta: nextMeta, toApply };
}

/** Union of two id -> deletion-time maps; the newest deletion time wins per id. */
function mergeTombstoneMap(...sources) {
  const merged = {};
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const [id, at] of Object.entries(source)) {
      if (!isNonEmptyString(id) || typeof at !== "string") continue;
      if (!merged[id] || toMillis(at) > toMillis(merged[id])) merged[id] = at;
    }
  }
  return Object.fromEntries(Object.entries(merged).sort(([x], [y]) => (x < y ? -1 : 1)));
}

/** Union of two tombstone files; the newest deletion time wins per id. */
function mergeTombstones(a, b) {
  const out = {};
  for (const kind of TOMBSTONE_KINDS) out[kind] = mergeTombstoneMap(a?.[kind], b?.[kind]);
  return out;
}

/** Ids in `exportedIds` that `localIds` no longer holds, stamped `now`. */
function deriveDeletedIds({ exportedIds = [], localIds = [], now }) {
  const out = {};
  const at = iso(now);
  const present = new Set(Array.isArray(localIds) ? localIds : []);
  for (const id of Array.isArray(exportedIds) ? exportedIds : []) {
    if (isNonEmptyString(id) && !present.has(id)) out[id] = at;
  }
  return out;
}

/**
 * Ids this device exported from its own rows last time that are gone locally
 * now. They become tombstones, which only stop re-import elsewhere.
 */
function deriveLocalDeletions({ exportedIds = {}, localIds = {}, now }) {
  const out = {};
  for (const kind of TOMBSTONE_KINDS) {
    out[kind] = deriveDeletedIds({
      exportedIds: exportedIds[kind],
      localIds: localIds[kind],
      now,
    });
  }
  return out;
}

module.exports = {
  mergeSettings,
  mergeTombstones,
  deriveLocalDeletions,
  deriveDeletedIds,
  mergeTombstoneMap,
  TOMBSTONE_KINDS,
  toMillis,
  hashValue,
  foldKey,
  mergeHistory,
  mergeDictionary,
  mergeSnippets,
  mergeNotes,
};
