// Fork-only: the local "What was sent" store of one-pass dictations.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { SendRecordStore, createThumbnailMaker } = require("../../src/helpers/sendRecords");

const ID = "0b0f3c1e-1111-4222-8333-444455556666";
const SHOT = "data:image/jpeg;base64,RlVMTFNJWkVTQ1JFRU4=";
const THUMB = "data:image/jpeg;base64,VEhVTUI=";
const input = (overrides = {}) => ({
  transcriptionId: null,
  clientTranscriptionId: ID,
  model: "dictation",
  effort: "low",
  effortSent: "low",
  systemPrompt: "RULES\n\nOUTPUT",
  userText: "The attached audio is the dictation.",
  hasAudio: true,
  audioBytes: 32000,
  audioMime: "audio/webm",
  screenshotDataUrl: SHOT,
  sections: [
    { name: "cleanup", chars: 5 },
    { name: "output", chars: 6 },
  ],
  tokens: { promptTokens: 900, completionTokens: 40, totalTokens: 940 },
  timings: { captureMs: 12, requestMs: 1500, totalMs: 1530 },
  outcome: "ok",
  ...overrides,
});

function tempStore(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "openwhispr-send-records-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "send-records");
  return { dir, store: new SendRecordStore({ dir, ...options }) };
}

const idFor = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const age = (dir, id, msAgo) => {
  const at = new Date(Date.now() - msAgo);
  fs.utimesSync(path.join(dir, `${id}.json`), at, at);
};

test("a saved record reads back with a thumbnail, never the full screenshot", (t) => {
  const seen = [];
  const { dir, store } = tempStore(t, {
    makeThumbnail: (url) => (seen.push(url), THUMB),
  });
  assert.deepEqual(store.save(input()), { success: true });
  assert.deepEqual(seen, [SHOT]);

  const record = store.get(ID);
  assert.equal(record.clientTranscriptionId, ID);
  assert.equal(record.model, "dictation");
  assert.equal(record.effort, "low");
  assert.equal(record.effortSent, "low");
  assert.equal(record.systemPrompt, "RULES\n\nOUTPUT");
  assert.equal(record.userText, "The attached audio is the dictation.");
  assert.deepEqual(record.sections, input().sections);
  assert.deepEqual(record.tokens, input().tokens);
  assert.deepEqual(record.timings, input().timings);
  assert.equal(record.audioBytes, 32000);
  assert.equal(record.hasScreenshot, true);
  assert.equal(record.screenshotThumb, THUMB);
  assert.equal(typeof record.createdAt, "number");

  const raw = fs.readFileSync(path.join(dir, `${ID}.json`), "utf8");
  assert.ok(!raw.includes("RlVMTFNJWkVTQ1JFRU4"), "the full screenshot is never written");
  assert.ok(!("screenshotDataUrl" in record));
  assert.equal(store.has(ID), true);
});

test("without a thumbnail maker the screenshot is dropped, not stored", (t) => {
  const { store } = tempStore(t);
  store.save(input());
  const record = store.get(ID);
  assert.equal(record.hasScreenshot, true);
  assert.equal(record.screenshotThumb, null);
});

test("a record with an unsafe id is refused and writes nothing", (t) => {
  const { dir, store } = tempStore(t);
  for (const clientTranscriptionId of ["../evil", "", "a/b\\c", null, 42, "x".repeat(80)]) {
    assert.equal(store.save(input({ clientTranscriptionId })).success, false);
  }
  assert.equal(store.save(null).success, false);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(store.get("../evil"), null);
  assert.equal(store.has("../evil"), false);
});

test("input is bounded and typed", (t) => {
  const { store } = tempStore(t, { makeThumbnail: () => "data:text/html;base64,PGI+" });
  const sections = Array.from({ length: 40 }, (_, i) => ({ name: `s${i}`, chars: i }));
  store.save(
    input({
      model: { evil: true },
      effort: 3,
      effortSent: "x".repeat(33),
      sections: [...sections, { name: 7 }],
      tokens: { promptTokens: -1, completionTokens: "9", totalTokens: null },
      timings: { captureMs: Number.NaN },
      screenshotDataUrl: "data:text/html;base64,PGI+",
    })
  );
  const record = store.get(ID);
  assert.equal(record.model, null);
  assert.equal(record.effort, null);
  assert.equal(record.effortSent, null);
  assert.equal(record.sections.length, 32);
  assert.equal(record.tokens, null);
  assert.deepEqual(record.timings, { captureMs: null, requestMs: null, totalMs: null });
  assert.equal(record.hasScreenshot, false);
  assert.equal(record.screenshotThumb, null);
});

test("a thumbnail that is not an image is not kept", (t) => {
  const { store } = tempStore(t, { makeThumbnail: () => "data:text/html;base64,PGI+" });
  store.save(input());
  assert.equal(store.get(ID).screenshotThumb, null);
});

test("only the newest records are kept up to the cap", (t) => {
  const { dir, store } = tempStore(t, { maxRecords: 3 });
  for (let n = 1; n <= 5; n++) {
    store.save(input({ clientTranscriptionId: idFor(n) }));
    age(dir, idFor(n), (10 - n) * 60_000);
  }
  assert.deepEqual(store.listIds().sort(), [idFor(3), idFor(4), idFor(5)]);
});

test("retention purges records older than its days", (t) => {
  const { dir, store } = tempStore(t);
  store.save(input({ clientTranscriptionId: idFor(1) }));
  store.save(input({ clientTranscriptionId: idFor(2) }));
  age(dir, idFor(1), 10 * 86_400_000);
  assert.equal(store.purgeOlderThan(7), 1);
  assert.deepEqual(store.listIds(), [idFor(2)]);
  assert.equal(store.purgeOlderThan(0), 0, "0 days is not a retention period");
});

test("delete and clear remove records", (t) => {
  const { store } = tempStore(t);
  store.save(input({ clientTranscriptionId: idFor(1) }));
  store.save(input({ clientTranscriptionId: idFor(2) }));
  assert.deepEqual(store.delete(idFor(1)), { success: true, deleted: true });
  assert.deepEqual(store.delete(idFor(1)), { success: true, deleted: false });
  assert.equal(store.delete("../x").success, false);
  assert.equal(store.get(idFor(1)), null);
  assert.equal(store.clear(), 1);
  assert.deepEqual(store.listIds(), []);
  assert.equal(store.clear(), 0, "clearing a missing folder is not an error");
});

test("a corrupt file reads as no record", (t) => {
  const { dir, store } = tempStore(t);
  store.save(input());
  fs.writeFileSync(path.join(dir, `${ID}.json`), "{not json");
  assert.equal(store.get(ID), null);
});

test("the thumbnail maker shrinks the long edge to 320 px and encodes JPEG", () => {
  const calls = [];
  const image = (width, height) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: (size) => (calls.push(size), image(size.width, size.height)),
    toJPEG: (quality) => (calls.push({ quality }), Buffer.from("JPEG")),
  });
  const make = createThumbnailMaker({ createFromDataURL: () => image(1600, 900) });
  assert.equal(make(SHOT), `data:image/jpeg;base64,${Buffer.from("JPEG").toString("base64")}`);
  assert.deepEqual(calls[0], { width: 320, height: 180, quality: "good" });
  assert.equal(calls[1].quality, 70);

  const empty = createThumbnailMaker({ createFromDataURL: () => ({ isEmpty: () => true }) });
  assert.equal(empty(SHOT), null);
  const throws = createThumbnailMaker({
    createFromDataURL: () => {
      throw new Error("bad");
    },
  });
  assert.equal(throws(SHOT), null);
});

test("a record links to its history row and goes with it", (t) => {
  const { store } = tempStore(t);
  store.save(input({ clientTranscriptionId: idFor(1) }));
  store.save(input({ clientTranscriptionId: idFor(2) }));
  store.save(input({ clientTranscriptionId: idFor(3) }));
  assert.equal(store.linkTranscription(idFor(1), 11), true);
  assert.equal(store.linkTranscription(idFor(2), 12), true);
  assert.equal(store.linkTranscription(idFor(9), 19), false, "no record, nothing to link");
  assert.equal(store.linkTranscription(idFor(3), "x"), false);
  assert.equal(store.get(idFor(1)).transcriptionId, 11);

  assert.equal(store.deleteForTranscriptionIds([11, "12", 99]), 2);
  assert.deepEqual(store.listIds(), [idFor(3)]);
});

test("a stray temp file is removed by clear and by the retention purge", (t) => {
  const { dir, store } = tempStore(t);
  store.save(input());
  const stray = path.join(dir, `.${idFor(1)}.tmp`);
  fs.writeFileSync(stray, "{}");
  store.clear();
  assert.equal(fs.existsSync(stray), false, "clear");
  fs.writeFileSync(stray, "{}");
  store.purgeOlderThan(30);
  assert.equal(fs.existsSync(stray), false, "purge");
});

test("a failed write leaves no temp file behind", (t) => {
  const { dir, store } = tempStore(t);
  // A folder where the record goes makes the rename fail.
  fs.mkdirSync(path.join(dir, `${ID}.json`), { recursive: true });
  assert.equal(store.save(input()).success, false);
  assert.deepEqual(
    fs.readdirSync(dir).filter((f) => f.endsWith(".tmp")),
    []
  );
});

test("unlinked records can be cleared; the newest linked rows come first", (t) => {
  const { dir, store } = tempStore(t);
  store.save(input({ clientTranscriptionId: idFor(1) }));
  store.linkTranscription(idFor(1), 11);
  age(dir, idFor(1), 120_000);
  store.save(input({ clientTranscriptionId: idFor(2) }));
  store.linkTranscription(idFor(2), 12);
  age(dir, idFor(2), 60_000);
  store.save(input({ clientTranscriptionId: idFor(3) }));
  assert.deepEqual(store.linkedNewestFirst(), [12, 11]);
  assert.equal(store.deleteUnlinked(), 1);
  assert.deepEqual(store.listIds().sort(), [idFor(1), idFor(2)]);
});

test("clearing keeps the records of other accounts' rows", (t) => {
  const { store } = tempStore(t);
  store.save(input({ clientTranscriptionId: idFor(1) }));
  store.save(input({ clientTranscriptionId: idFor(2) }));
  store.linkTranscription(idFor(2), 22);
  assert.equal(store.clear({ exceptTranscriptionIds: [22] }), 1);
  assert.deepEqual(store.listIds(), [idFor(2)]);
});
