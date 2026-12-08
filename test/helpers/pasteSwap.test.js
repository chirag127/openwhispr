// Fork-only: after a cleaned paste, one click or hotkey swaps the pasted text
// for the speaker's raw words by backspacing over it and pasting again.
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  countBackspaces,
  createPasteSwapManager,
  PASTE_SWAP_MAX_CHARS,
} = require("../../src/helpers/pasteSwap");

// Plan section 2: one Backspace per code point (Win32 edit controls and
// conhost delete a code point at a time), CRLF as one.
test("backspaces count code points: emoji, CRLF and a trailing space", () => {
  assert.equal(countBackspaces("ok "), 3);
  assert.equal(countBackspaces("hi 👍🏽 "), 6);
  assert.equal(countBackspaces("👨‍👩‍👧"), 5);
  assert.equal(countBackspaces("a\r\nb"), 3);
  assert.equal(countBackspaces(""), 0);
  assert.equal(countBackspaces(undefined), 0);
});

const TARGET = { kind: "win-hwnd", id: "00000000000A1B2C", exeName: "code.exe", isTerminal: false };

function setup({ platform = "win32", foreground = "A1B2C", pasted = true } = {}) {
  let clock = 1000;
  const calls = [];
  const timers = new Map();
  let nextTimer = 1;
  const registered = new Map();
  const results = [];
  const manager = createPasteSwapManager({
    platform,
    now: () => clock,
    setTimer: (fn, ms) => {
      const id = nextTimer++;
      timers.set(id, { fn, at: clock + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id),
    clipboardManager: {
      runClipboardOperation: async (op) => {
        calls.push(["queue"]);
        return op();
      },
      _pasteText: async (text, options) => {
        calls.push(["paste", text, options.targetWindow]);
        return { pasted, restoreComplete: Promise.resolve() };
      },
    },
    detectForeground: async () => {
      calls.push(["detect"]);
      return typeof foreground === "function" ? foreground() : foreground;
    },
    sendBackspaces: async (count) => {
      calls.push(["backspace", count]);
    },
    shortcuts: {
      register: (accelerator, callback) => {
        if (accelerator === "Bad+Key") return false;
        registered.set(accelerator, callback);
        return true;
      },
      unregister: (accelerator) => registered.delete(accelerator),
    },
    onResult: (result) => results.push(result),
  });
  const advance = (ms) => {
    clock += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= clock) {
        timers.delete(id);
        timer.fn();
      }
    }
  };
  return { manager, calls, registered, results, advance };
}

const record = (manager, overrides = {}) =>
  manager.recordPaste({
    text: "Cleaned text.",
    pastedText: "Cleaned text. ",
    target: TARGET,
    ...overrides,
  });

test("arm refuses with a reason the toast can explain", async (t) => {
  await t.test("off Windows", async () => {
    const { manager } = setup({ platform: "darwin" });
    record(manager);
    assert.deepEqual(await manager.arm({ rawText: "raw words" }), {
      success: false,
      reason: "unsupported-platform",
      hotkeyRegistered: false,
    });
  });

  await t.test("with no recorded paste", async () => {
    const { manager } = setup();
    assert.equal((await manager.arm({ rawText: "raw" })).reason, "stale");
  });

  await t.test("with no target window", async () => {
    const { manager } = setup();
    record(manager, { target: null });
    assert.equal((await manager.arm({ rawText: "raw" })).reason, "no-target");
  });

  await t.test("for text too long to backspace over", async () => {
    const { manager } = setup();
    record(manager);
    const long = "x".repeat(PASTE_SWAP_MAX_CHARS + 1);
    assert.equal((await manager.arm({ rawText: long })).reason, "too-long");
  });

  await t.test("for several lines in a terminal", async () => {
    const { manager } = setup();
    record(manager, { target: { ...TARGET, isTerminal: true } });
    assert.equal(
      (await manager.arm({ rawText: "line one\nline two" })).reason,
      "multiline-terminal"
    );
  });

  await t.test("once the next dictation started", async () => {
    const { manager } = setup();
    record(manager);
    manager.invalidate();
    assert.equal((await manager.arm({ rawText: "raw" })).reason, "stale");
  });

  await t.test("after the time to live", async () => {
    const { manager, advance } = setup();
    record(manager);
    advance(16000);
    assert.equal((await manager.arm({ rawText: "raw" })).reason, "stale");
  });
});

test("arm registers the hotkey only while armed and is idempotent", async () => {
  const { manager, registered, advance } = setup();
  record(manager);
  const first = await manager.arm({
    rawText: "raw words",
    ttlMs: 15000,
    hotkey: "CommandOrControl+Alt+Z",
  });
  assert.deepEqual(first, { success: true, hotkeyRegistered: true });
  assert.ok(registered.has("CommandOrControl+Alt+Z"));
  assert.deepEqual(
    await manager.arm({ rawText: "raw words", ttlMs: 15000, hotkey: "CommandOrControl+Alt+Z" }),
    first,
    "a second arm for the same paste changes nothing"
  );
  advance(15001);
  assert.equal(registered.size, 0, "the TTL unregisters the hotkey");
  assert.equal((await manager.execute()).reason, "stale");
});

test("a hotkey that can't register leaves click-only swapping", async () => {
  const { manager, registered } = setup();
  record(manager);
  assert.deepEqual(await manager.arm({ rawText: "raw", hotkey: "Bad+Key" }), {
    success: true,
    hotkeyRegistered: false,
  });
  assert.deepEqual(await manager.arm({ rawText: "raw", hotkey: "" }), {
    success: true,
    hotkeyRegistered: false,
  });
  assert.equal(registered.size, 0);
});

test("execute checks focus, backspaces, then pastes the raw words, never restoring alone", async () => {
  const { manager, calls } = setup();
  record(manager);
  await manager.arm({ rawText: "um raw words" });
  assert.deepEqual(await manager.execute(), { success: true, now: "raw" });
  assert.deepEqual(calls, [
    ["queue"],
    ["detect"],
    ["backspace", "Cleaned text. ".length],
    ["paste", "um raw words ", TARGET.id],
  ]);

  calls.length = 0;
  assert.deepEqual(await manager.execute(), { success: true, now: "cleaned" }, "it toggles back");
  assert.deepEqual(calls.slice(1), [
    ["detect"],
    ["backspace", "um raw words ".length],
    ["paste", "Cleaned text. ", TARGET.id],
  ]);
});

test("another window in front refuses with focus-changed and sends no keys", async () => {
  const { manager, calls } = setup({ foreground: "FFFF" });
  record(manager);
  await manager.arm({ rawText: "raw" });
  assert.deepEqual(await manager.execute(), {
    success: false,
    now: "cleaned",
    reason: "focus-changed",
  });
  assert.deepEqual(
    calls.filter(([kind]) => kind === "backspace" || kind === "paste"),
    []
  );
});

test("an unreadable foreground is not the target", async () => {
  const { manager } = setup({ foreground: null });
  record(manager);
  await manager.arm({ rawText: "raw" });
  assert.equal((await manager.execute()).reason, "focus-changed");
});

test("a held-back paste reports a failed swap", async () => {
  const { manager } = setup({ pasted: false });
  record(manager);
  await manager.arm({ rawText: "raw" });
  const result = await manager.execute();
  assert.equal(result.success, false);
  assert.equal(result.reason, "paste-failed");
});

test("the hotkey runs the swap and reports the result", async () => {
  const { manager, registered, results } = setup();
  record(manager);
  await manager.arm({ rawText: "raw", hotkey: "CommandOrControl+Alt+Z" });
  registered.get("CommandOrControl+Alt+Z")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(results, [{ success: true, now: "raw", source: "hotkey" }]);
});

test("a new paste or disarm drops the armed swap", async () => {
  const { manager, registered } = setup();
  record(manager);
  await manager.arm({ rawText: "raw", hotkey: "CommandOrControl+Alt+Z" });
  record(manager, { text: "Next.", pastedText: "Next. " });
  assert.equal(registered.size, 0);
  assert.equal((await manager.execute()).reason, "stale");

  await manager.arm({ rawText: "next raw", hotkey: "CommandOrControl+Alt+Z" });
  manager.disarm();
  assert.equal(registered.size, 0);
  assert.equal((await manager.execute()).reason, "stale");
});

test("bad input to arm is refused", async () => {
  const { manager } = setup();
  record(manager);
  assert.equal((await manager.arm({ rawText: 42 })).success, false);
  assert.equal((await manager.arm(null)).success, false);
});
