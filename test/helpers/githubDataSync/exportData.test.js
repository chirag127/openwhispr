const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const {
  historyPath,
  buildExportFiles,
  writeExportFiles,
  readRepoFiles,
} = require("../../../src/helpers/githubDataSync/exportData.js");

const row = (id, timestamp, extra = {}) => ({
  client_transcription_id: id,
  text: `text ${id}`,
  raw_text: null,
  status: "completed",
  timestamp,
  created_at: timestamp,
  error_message: "never exported",
  has_audio: 1,
  ...extra,
});

function sample() {
  return {
    history: [row("b", "2026-12-02 10:00:00"), row("a", "2026-11-30 23:59:59"), row("c", "bad")],
    dictionary: [
      { client_dict_id: "2", word: "Zeta", source: "manual", created_at: "x", updated_at: "y" },
      { client_dict_id: "1", word: "Alpha", source: "learned", created_at: "x", updated_at: "y" },
    ],
    snippets: [{ client_snippet_id: "s", trigger: "t", replacement: "r", extra: 1 }],
    notes: null,
    settings: {
      localStorage: { theme: { value: "light", updatedAt: "t", deviceId: "A" } },
      env: { UI_LANGUAGE: { value: "en", updatedAt: "t" } },
    },
    tombstones: { transcriptions: { z: "t" }, dictionary: {}, snippets: {} },
    manifest: {
      schema: 1,
      devices: { A: { lastSyncAt: "t", appVersion: "1", platform: "win32" } },
    },
  };
}

test("historyPath groups by UTC month and parks unreadable times", () => {
  assert.equal(historyPath({ timestamp: "2026-12-02 10:00:00" }), "history/2026/2026-12.json");
  assert.equal(historyPath({ timestamp: "2026-11-30T23:59:59.000Z" }), "history/2026/2026-11.json");
  assert.equal(
    historyPath({ timestamp: "", created_at: "2025-01-05 00:00:00" }),
    "history/2025/2025-01.json"
  );
  assert.equal(historyPath({ timestamp: "bad" }), "history/unknown.json");
});

test("buildExportFiles is stable: sorted ids, fixed fields, LF and a trailing newline", () => {
  const files = buildExportFiles(sample());
  assert.deepEqual([...files.keys()].sort(), [
    ".gitattributes",
    "README.md",
    "dictionary.json",
    "history/2026/2026-11.json",
    "history/2026/2026-12.json",
    "history/unknown.json",
    "manifest.json",
    "settings.json",
    "snippets.json",
    "tombstones.json",
  ]);
  const dict = JSON.parse(files.get("dictionary.json"));
  assert.deepEqual(
    dict.map((d) => d.client_dict_id),
    ["1", "2"]
  );
  const december = JSON.parse(files.get("history/2026/2026-12.json"));
  assert.equal(Object.hasOwn(december[0], "error_message"), false);
  assert.equal(Object.hasOwn(december[0], "has_audio"), false);
  assert.deepEqual(JSON.parse(files.get("snippets.json")), [
    { client_snippet_id: "s", trigger: "t", replacement: "r", created_at: null, updated_at: null },
  ]);
  for (const [name, content] of files) {
    assert.equal(content.endsWith("\n"), true, name);
    assert.equal(content.includes("\r"), false, name);
  }
  assert.equal(files.get(".gitattributes"), "* text eol=lf\n");
  const again = buildExportFiles({ ...sample(), dictionary: [...sample().dictionary].reverse() });
  assert.deepEqual([...again.entries()].sort(), [...files.entries()].sort());
});

test("notes are written only when included", () => {
  const files = buildExportFiles({
    ...sample(),
    notes: [{ client_note_id: "n", title: "T", content: "C", secret_field: "x" }],
  });
  assert.deepEqual(JSON.parse(files.get("notes.json")), [
    {
      client_note_id: "n",
      title: "T",
      content: "C",
      enhanced_content: null,
      note_type: null,
      created_at: null,
      updated_at: null,
    },
  ]);
});

test("writeExportFiles removes stale history months and notes, and readRepoFiles round-trips", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ow-sync-export-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  writeExportFiles(
    dir,
    buildExportFiles({ ...sample(), notes: [{ client_note_id: "n", title: "T" }] })
  );
  const back = readRepoFiles(dir);
  assert.deepEqual(back.history.map((r) => r.client_transcription_id).sort(), ["a", "b", "c"]);
  assert.equal(back.notes.length, 1);
  assert.equal(back.settings.localStorage.theme.value, "light");
  assert.equal(back.tombstones.transcriptions.z, "t");

  writeExportFiles(
    dir,
    buildExportFiles({ ...sample(), history: [row("b", "2026-12-02 10:00:00")] })
  );
  assert.equal(fs.existsSync(path.join(dir, "history", "2026", "2026-11.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "history", "unknown.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "notes.json")), false);
  assert.equal(fs.existsSync(path.join(dir, "history", "2026", "2026-12.json")), true);
});

test("readRepoFiles of an empty folder gives empty data, and bad JSON is an import failure", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ow-sync-read-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const empty = readRepoFiles(dir);
  assert.deepEqual(empty.history, []);
  assert.deepEqual(empty.dictionary, []);
  assert.deepEqual(empty.settings, { localStorage: {}, env: {} });
  assert.deepEqual(empty.tombstones, { transcriptions: {}, dictionary: {}, snippets: {} });
  fs.writeFileSync(path.join(dir, "dictionary.json"), "{not json");
  assert.throws(
    () => readRepoFiles(dir),
    (err) => err.code === "IMPORT_FAILED"
  );
  fs.writeFileSync(path.join(dir, "dictionary.json"), "{}");
  assert.throws(
    () => readRepoFiles(dir),
    (err) => err.code === "IMPORT_FAILED"
  );
});
