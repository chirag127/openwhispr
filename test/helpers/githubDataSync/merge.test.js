const test = require("node:test");
const assert = require("node:assert/strict");

const {
  toMillis,
  mergeHistory,
  mergeDictionary,
  mergeSnippets,
  mergeNotes,
  mergeSettings,
  mergeTombstones,
  deriveLocalDeletions,
} = require("../../../src/helpers/githubDataSync/merge.js");

const h = (id, text, extra = {}) => ({ client_transcription_id: id, text, ...extra });
const w = (id, word, updated_at, extra = {}) => ({
  client_dict_id: id,
  word,
  created_at: "2026-01-01 00:00:00",
  updated_at,
  ...extra,
});

test("toMillis reads SQLite UTC and ISO timestamps alike", () => {
  assert.equal(toMillis("2026-12-01 10:00:00"), Date.parse("2026-12-01T10:00:00Z"));
  assert.equal(toMillis("2026-12-01T10:00:00.000Z"), Date.parse("2026-12-01T10:00:00Z"));
  assert.equal(toMillis(null), 0);
  assert.equal(toMillis("garbage"), 0);
});

test("history is a union by id, sorted, and remote-only rows are imported", () => {
  const out = mergeHistory({
    local: [h("b", "local b"), h("a", "local a")],
    remote: [h("c", "remote c"), h("a", "remote a")],
    tombstones: {},
  });
  assert.deepEqual(
    out.rows.map((r) => r.client_transcription_id),
    ["a", "b", "c"]
  );
  assert.equal(out.rows[0].text, "local a", "local text wins for a shared id");
  assert.deepEqual(
    out.toImport.map((r) => r.client_transcription_id),
    ["c"]
  );
});

test("history never imports or exports a tombstoned row, and never asks to delete local rows", () => {
  const out = mergeHistory({
    local: [h("a", "kept locally")],
    remote: [h("a", "x"), h("z", "deleted elsewhere")],
    tombstones: { a: "2026-12-01T00:00:00.000Z", z: "2026-12-01T00:00:00.000Z" },
  });
  assert.deepEqual(out.rows, []);
  assert.deepEqual(out.toImport, []);
  assert.equal(Object.hasOwn(out, "toDelete"), false);
});

test("history skips remote rows without an id or text", () => {
  const out = mergeHistory({
    local: [],
    remote: [{ text: "no id" }, h("", "blank id"), h("x", ""), null, h("ok", "fine")],
    tombstones: {},
  });
  assert.deepEqual(
    out.toImport.map((r) => r.client_transcription_id),
    ["ok"]
  );
});

test("dictionary: newer updated_at wins for a shared id and asks for a local update", () => {
  const out = mergeDictionary({
    local: [w("1", "Kubernetes", "2026-12-01 10:00:00")],
    remote: [w("1", "Kubernetes CLI", "2026-12-02 10:00:00")],
    tombstones: {},
  });
  assert.equal(out.rows[0].word, "Kubernetes CLI");
  assert.deepEqual(
    out.toUpdate.map((r) => r.word),
    ["Kubernetes CLI"]
  );
  const older = mergeDictionary({
    local: [w("1", "Mine", "2026-12-03 10:00:00")],
    remote: [w("1", "Theirs", "2026-12-02 10:00:00")],
    tombstones: {},
  });
  assert.equal(older.rows[0].word, "Mine");
  assert.deepEqual(older.toUpdate, []);
});

test("dictionary: a folded-key collision keeps one deterministic winner on every device", () => {
  const a = w("aaa", "OpenWhispr", "2026-12-01 10:00:00");
  const b = w("bbb", "openwhispr", "2026-12-01 10:00:00");
  const onA = mergeDictionary({ local: [a], remote: [b], tombstones: {} });
  const onB = mergeDictionary({ local: [b], remote: [a], tombstones: {} });
  assert.deepEqual(onA.rows, onB.rows);
  assert.equal(onA.rows.length, 1);
  assert.equal(onA.rows[0].client_dict_id, "aaa");
  assert.deepEqual(onB.toImport, [], "the loser's folded key already exists locally");
});

test("dictionary: a remote tombstone never deletes a newer local live row", () => {
  const out = mergeDictionary({
    local: [w("1", "Revived", "2026-12-05 10:00:00")],
    remote: [],
    tombstones: { 1: "2026-12-04T00:00:00.000Z", 2: "2026-12-04T00:00:00.000Z" },
  });
  assert.deepEqual(
    out.rows.map((r) => r.word),
    ["Revived"]
  );
  assert.deepEqual(Object.keys(out.tombstones), ["2"], "the stale tombstone is pruned");
});

test("dictionary: an older local row under a tombstone stays local but leaves the export", () => {
  const out = mergeDictionary({
    local: [w("1", "Gone", "2026-12-01 10:00:00")],
    remote: [w("1", "Gone", "2026-12-01 10:00:00")],
    tombstones: { 1: "2026-12-04T00:00:00.000Z" },
  });
  assert.deepEqual(out.rows, []);
  assert.deepEqual(out.toImport, []);
  assert.deepEqual(out.toUpdate, []);
});

test("snippets merge by id and folded trigger like the dictionary", () => {
  const s = (id, trigger, replacement, updated_at) => ({
    client_snippet_id: id,
    trigger,
    replacement,
    created_at: "2026-01-01 00:00:00",
    updated_at,
  });
  const out = mergeSnippets({
    local: [s("1", "addr", "1 Main St", "2026-12-01 10:00:00")],
    remote: [
      s("1", "addr", "2 Side St", "2026-12-02 10:00:00"),
      s("2", "ADDR", "dup", "2026-12-03 10:00:00"),
      s("3", "sig", "Regards", "2026-12-01 10:00:00"),
    ],
    tombstones: {},
  });
  assert.deepEqual(
    out.rows.map((r) => r.client_snippet_id),
    ["2", "3"]
  );
  assert.deepEqual(
    out.toUpdate.map((r) => r.replacement),
    ["2 Side St"]
  );
  assert.deepEqual(
    out.toImport.map((r) => r.client_snippet_id),
    ["3"],
    "a folded-key collision with a local row is never imported"
  );
});

test("notes are a union by id, newer updated_at wins, nothing is imported", () => {
  const n = (id, title, updated_at) => ({ client_note_id: id, title, updated_at });
  const out = mergeNotes({
    local: [
      n("a", "local newer", "2026-12-05 00:00:00"),
      n("b", "local only", "2026-12-01 00:00:00"),
    ],
    remote: [
      n("a", "remote older", "2026-12-04 00:00:00"),
      n("c", "remote only", "2026-12-01 00:00:00"),
    ],
  });
  assert.deepEqual(
    out.rows.map((r) => r.title),
    ["local newer", "local only", "remote only"]
  );
});

test("settings: remote wins on the first sync, then the newer updatedAt wins", () => {
  const first = mergeSettings({
    local: { theme: "dark", uiLanguage: "en" },
    meta: {},
    remote: { theme: { value: "light", updatedAt: "2026-12-01T00:00:00.000Z", deviceId: "B" } },
    deviceId: "A",
    now: Date.parse("2026-12-08T00:00:00.000Z"),
  });
  assert.deepEqual(first.toApply, { theme: "light" });
  assert.equal(first.merged.theme.value, "light");
  assert.equal(first.merged.uiLanguage.value, "en");
  assert.equal(first.merged.uiLanguage.deviceId, "A");
  assert.equal(first.merged.uiLanguage.updatedAt, "2026-12-08T00:00:00.000Z");

  // A later local change is stamped and beats the older remote value.
  const later = mergeSettings({
    local: { theme: "sepia", uiLanguage: "en" },
    meta: first.meta,
    remote: first.merged,
    deviceId: "A",
    now: Date.parse("2026-12-09T00:00:00.000Z"),
  });
  assert.deepEqual(later.toApply, {});
  assert.equal(later.merged.theme.value, "sepia");
  assert.equal(later.merged.theme.updatedAt, "2026-12-09T00:00:00.000Z");
  assert.equal(
    later.merged.uiLanguage.updatedAt,
    "2026-12-08T00:00:00.000Z",
    "unchanged keeps its time"
  );
});

test("settings: a remote-only key is applied, and no snapshot keeps the remote file as is", () => {
  const out = mergeSettings({
    local: {},
    meta: {},
    remote: { theme: { value: "light", updatedAt: "2026-12-01T00:00:00.000Z", deviceId: "B" } },
    deviceId: "A",
    now: 1,
  });
  assert.deepEqual(out.toApply, { theme: "light" });
  const none = mergeSettings({
    local: null,
    meta: {},
    remote: { theme: { value: "light", updatedAt: "2026-12-01T00:00:00.000Z", deviceId: "B" } },
    deviceId: "A",
    now: 1,
  });
  assert.deepEqual(none.toApply, {});
  assert.equal(none.merged.theme.value, "light");
});

test("mergeTombstones keeps the union and the newest deletion time", () => {
  const out = mergeTombstones(
    {
      transcriptions: { a: "2026-12-01T00:00:00.000Z" },
      dictionary: { x: "2026-12-01T00:00:00.000Z" },
    },
    { transcriptions: { a: "2026-12-03T00:00:00.000Z", b: "2026-12-02T00:00:00.000Z" } }
  );
  assert.deepEqual(out, {
    transcriptions: { a: "2026-12-03T00:00:00.000Z", b: "2026-12-02T00:00:00.000Z" },
    dictionary: { x: "2026-12-01T00:00:00.000Z" },
    snippets: {},
  });
});

test("deriveLocalDeletions tombstones only exported ids that are gone locally", () => {
  const out = deriveLocalDeletions({
    exportedIds: { transcriptions: ["a", "b"], dictionary: ["x"], snippets: [] },
    localIds: { transcriptions: ["a"], dictionary: ["x", "y"], snippets: ["s"] },
    now: Date.parse("2026-12-08T00:00:00.000Z"),
  });
  assert.deepEqual(out, {
    transcriptions: { b: "2026-12-08T00:00:00.000Z" },
    dictionary: {},
    snippets: {},
  });
});
