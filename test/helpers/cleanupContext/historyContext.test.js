const test = require("node:test");
const assert = require("node:assert/strict");

const { readTranscriptionContext } = require("../../../src/helpers/cleanupContext/historyContext");

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

function row(id, minutesAgo, fields = {}) {
  const stamp = new Date(NOW - minutesAgo * 60_000).toISOString().replace("T", " ").slice(0, 19);
  return {
    id,
    text: `cleaned ${id}`,
    raw_text: `raw ${id}`,
    status: "completed",
    timestamp: stamp,
    ...fields,
  };
}

function fakeDb(rows) {
  const calls = [];
  return {
    calls,
    getTranscriptions(limit) {
      calls.push(limit);
      return rows.slice(0, limit);
    },
  };
}

test("recent dictations come from the window, and history leaves them out", () => {
  const db = fakeDb([
    row(9, 1),
    row(8, 5),
    row(7, 30, { status: "failed" }),
    row(6, 90),
    row(5, 120, { raw_text: null }),
    row(4, 200),
    row(3, 300),
    row(2, 400),
  ]);

  const context = readTranscriptionContext(db, {
    recentCount: 5,
    recentMinutes: 60,
    historyCount: 2,
    now: NOW,
  });

  assert.deepEqual(
    context.recentDictations.map((d) => [d.id, d.text]),
    [
      [8, "cleaned 8"],
      [9, "cleaned 9"],
    ],
    "oldest first, failed rows dropped"
  );
  assert.deepEqual(
    context.history.map((h) => [h.id, h.raw, h.cleaned]),
    [
      [4, "raw 4", "cleaned 4"],
      [6, "raw 6", "cleaned 6"],
    ],
    "no dictation already sent as recent, and only rows with raw text"
  );
});

test("recent dictations are capped by count", () => {
  const db = fakeDb([row(3, 1), row(2, 2), row(1, 3)]);
  const context = readTranscriptionContext(db, {
    recentCount: 2,
    recentMinutes: 60,
    historyCount: 0,
    now: NOW,
  });
  assert.deepEqual(
    context.recentDictations.map((d) => d.id),
    [2, 3]
  );
  assert.deepEqual(context.history, []);
});

test("long items are capped", () => {
  const db = fakeDb([row(1, 1, { text: "x".repeat(9000), raw_text: "y".repeat(9000) })]);
  const context = readTranscriptionContext(db, {
    recentCount: 0,
    historyCount: 1,
    now: NOW,
    itemChars: 100,
  });
  assert.equal(context.history[0].raw.length <= 101, true);
  assert.equal(context.history[0].cleaned.length <= 101, true);
});

test("zero budgets never touch the database", () => {
  const db = fakeDb([row(1, 1)]);
  assert.deepEqual(readTranscriptionContext(db, { recentCount: 0, historyCount: 0, now: NOW }), {
    recentDictations: [],
    history: [],
  });
  assert.deepEqual(db.calls, []);
});

test("blank and discarded rows are never context", () => {
  const db = fakeDb([row(2, 1, { text: "  " }), row(1, 2, { status: "discarded" })]);
  const context = readTranscriptionContext(db, {
    recentCount: 5,
    recentMinutes: 60,
    historyCount: 5,
    now: NOW,
  });
  assert.deepEqual(context, { recentDictations: [], history: [] });
});
