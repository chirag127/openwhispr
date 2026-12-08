// Fork-only: the file layout of the GitHub data sync repository. Every file
// is sorted by id and written as 2-space JSON with LF and a trailing newline,
// so an unchanged dataset produces an unchanged tree and no commit.

const fs = require("fs");
const path = require("path");
const { toMillis } = require("./merge");
const { isSyncableSettingValue } = require("./settingsFilter.js");

// error_message is left out: provider errors can echo request details.
const HISTORY_FIELDS = [
  "client_transcription_id",
  "text",
  "raw_text",
  "status",
  "timestamp",
  "created_at",
  "provider",
  "model",
  "route_kind",
  "error_code",
  "audio_duration_ms",
];
const DICTIONARY_FIELDS = ["client_dict_id", "word", "source", "created_at", "updated_at"];
const SNIPPET_FIELDS = ["client_snippet_id", "trigger", "replacement", "created_at", "updated_at"];
const NOTE_FIELDS = [
  "client_note_id",
  "title",
  "content",
  "enhanced_content",
  "note_type",
  "created_at",
  "updated_at",
];
const TOMBSTONE_KINDS = ["transcriptions", "dictionary", "snippets"];
const ENV_UNSAFE_VALUE = /[\r\n\u2028\u2029\0]/;
const ENV_SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|SESSION|COOKIE|AUTH/i;

function entryValue(entry) {
  return entry && typeof entry === "object" ? entry.value : undefined;
}

/**
 * The settings that may be written: every entry, remote ones included, passes
 * the same secret filter again, so a key an older build (or a hand edit) put
 * in the repo is never pushed back. `envKeys`, when given, is the allow-list.
 */
function filterExportSettings(settings, envKeys = null) {
  const localStorage = {};
  for (const [key, entry] of Object.entries(settings?.localStorage || {})) {
    if (isSyncableSettingValue(key, entryValue(entry))) localStorage[key] = entry;
  }
  const allowed = Array.isArray(envKeys) ? new Set(envKeys) : null;
  const env = {};
  for (const [key, entry] of Object.entries(settings?.env || {})) {
    const value = entryValue(entry);
    if (typeof value !== "string" || ENV_UNSAFE_VALUE.test(value)) continue;
    if (allowed ? !allowed.has(key) : ENV_SECRET_NAME.test(key)) continue;
    env[key] = entry;
  }
  return { localStorage, env };
}

const README = `# OpenWhispr data

Written by OpenWhispr's GitHub data sync. Each device pulls, merges and pushes
this repository on its own schedule.

- \`history/YYYY/YYYY-MM.json\`: dictation history text and metadata (no audio).
- \`dictionary.json\`, \`snippets.json\`: custom dictionary and snippets.
- \`notes.json\`: notes, when a device includes them.
- \`settings.json\`: non-secret settings. API keys and sign-in tokens are never written.
- \`tombstones.json\`: ids deleted on a device, so they are not imported again.

Edit with care: rows are matched by their client ids.
`;

function pick(row, fields) {
  const out = {};
  for (const field of fields) out[field] = row?.[field] ?? null;
  return out;
}

function sortedRows(rows, fields) {
  const id = fields[0];
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row && typeof row[id] === "string" && row[id])
    .map((row) => pick(row, fields))
    .sort((a, b) => (a[id] < b[id] ? -1 : a[id] > b[id] ? 1 : 0));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key]);
  return out;
}

function toJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** history/YYYY/YYYY-MM.json by the row's UTC month, or history/unknown.json. */
function historyPath(row) {
  const ms = toMillis(row?.timestamp) || toMillis(row?.created_at);
  if (!ms) return "history/unknown.json";
  const date = new Date(ms);
  const year = String(date.getUTCFullYear());
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `history/${year}/${year}-${month}.json`;
}

function buildManifestFile(manifest) {
  return toJson({ schema: 1, devices: sortKeys(manifest?.devices || {}) });
}

/**
 * Builds every repository file from merged data. `notes` null leaves notes.json
 * out. Returns Map<relPath, content>.
 */
function buildExportFiles({
  history,
  dictionary,
  snippets,
  notes,
  settings,
  tombstones,
  manifest,
  envKeys = null,
}) {
  const files = new Map();
  files.set("README.md", README);
  files.set(".gitattributes", "* text eol=lf\n");
  const months = new Map();
  for (const row of sortedRows(history, HISTORY_FIELDS)) {
    const file = historyPath(row);
    if (!months.has(file)) months.set(file, []);
    months.get(file).push(row);
  }
  for (const [file, rows] of months) files.set(file, toJson(rows));
  files.set("dictionary.json", toJson(sortedRows(dictionary, DICTIONARY_FIELDS)));
  files.set("snippets.json", toJson(sortedRows(snippets, SNIPPET_FIELDS)));
  if (Array.isArray(notes)) files.set("notes.json", toJson(sortedRows(notes, NOTE_FIELDS)));
  const safe = filterExportSettings(settings, envKeys);
  files.set(
    "settings.json",
    toJson({ schema: 1, localStorage: sortKeys(safe.localStorage), env: sortKeys(safe.env) })
  );
  const stones = {};
  for (const kind of TOMBSTONE_KINDS) stones[kind] = sortKeys(tombstones?.[kind] || {});
  // Written only once a note was deleted, so older files stay byte-identical.
  if (tombstones?.notes && Object.keys(tombstones.notes).length > 0) {
    stones.notes = sortKeys(tombstones.notes);
  }
  files.set("tombstones.json", toJson(stones));
  files.set("manifest.json", buildManifestFile(manifest));
  return files;
}

function listHistoryFiles(dir) {
  const root = path.join(dir, "history");
  const out = [];
  if (!fs.existsSync(root)) return out;
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".json")) out.push(`history/${entry.name}`);
    if (!entry.isDirectory()) continue;
    for (const file of fs.readdirSync(path.join(root, entry.name))) {
      if (file.endsWith(".json")) out.push(`history/${entry.name}/${file}`);
    }
  }
  return out.sort();
}

function writeOneFile(dir, rel, content) {
  const target = path.join(dir, ...rel.split("/"));
  const bytes = Buffer.byteLength(content, "utf8");
  let current = null;
  try {
    current = fs.readFileSync(target, "utf8");
  } catch {}
  if (current !== content) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
  return bytes;
}

/**
 * Writes the files into the working copy, only where content changed, and
 * removes history months (and notes.json unless preserveNotes is set) that the
 * export no longer holds.
 */
function writeExportFiles(dir, files, { preserveNotes = false } = {}) {
  for (const rel of listHistoryFiles(dir)) {
    if (!files.has(rel)) fs.rmSync(path.join(dir, rel), { force: true });
  }
  if (!preserveNotes && !files.has("notes.json")) {
    fs.rmSync(path.join(dir, "notes.json"), { force: true });
  }
  let bytes = 0;
  for (const [rel, content] of files) bytes += writeOneFile(dir, rel, content);
  return { bytes };
}

/** Same as writeExportFiles, yielding to the event loop between history months. */
async function writeExportFilesAsync(dir, files, { preserveNotes = false } = {}) {
  for (const rel of listHistoryFiles(dir)) {
    if (!files.has(rel)) fs.rmSync(path.join(dir, rel), { force: true });
  }
  if (!preserveNotes && !files.has("notes.json")) {
    fs.rmSync(path.join(dir, "notes.json"), { force: true });
  }
  let bytes = 0;
  for (const [rel, content] of files) {
    bytes += writeOneFile(dir, rel, content);
    if (rel.startsWith("history/")) await new Promise((resolve) => setImmediate(resolve));
  }
  return { bytes };
}

function importError(file) {
  return Object.assign(new Error(`Unreadable sync file: ${file}`), { code: "IMPORT_FAILED" });
}

function readJson(dir, rel, expect) {
  const target = path.join(dir, ...rel.split("/"));
  if (!fs.existsSync(target)) return null;
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch {
    throw importError(rel);
  }
  const ok = expect === "array" ? Array.isArray(parsed) : parsed && typeof parsed === "object";
  if (!ok || (expect === "object" && Array.isArray(parsed))) throw importError(rel);
  return parsed;
}

function objectOr(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

/** Reads the working copy. Missing files read as empty; malformed ones throw IMPORT_FAILED. */
function readRepoFiles(dir) {
  const history = [];
  for (const rel of listHistoryFiles(dir)) history.push(...readJson(dir, rel, "array"));
  const settings = readJson(dir, "settings.json", "object") || {};
  const stones = readJson(dir, "tombstones.json", "object") || {};
  const manifest = readJson(dir, "manifest.json", "object") || {};
  const tombstones = {};
  for (const kind of TOMBSTONE_KINDS) tombstones[kind] = objectOr(stones[kind]);
  const notes = readJson(dir, "notes.json", "array");
  return {
    history,
    dictionary: readJson(dir, "dictionary.json", "array") || [],
    snippets: readJson(dir, "snippets.json", "array") || [],
    notes: notes || [],
    noteTombstones: objectOr(stones.notes),
    settings: { localStorage: objectOr(settings.localStorage), env: objectOr(settings.env) },
    tombstones,
    manifest: { schema: 1, devices: objectOr(manifest.devices) },
  };
}

module.exports = {
  writeExportFiles,
  writeExportFilesAsync,
  writeOneFile,
  readRepoFiles,
  HISTORY_FIELDS,
  DICTIONARY_FIELDS,
  SNIPPET_FIELDS,
  NOTE_FIELDS,
  historyPath,
  buildExportFiles,
  buildManifestFile,
  filterExportSettings,
  toJson,
};
