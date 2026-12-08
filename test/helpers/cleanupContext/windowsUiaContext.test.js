const test = require("node:test");
const assert = require("node:assert/strict");

const {
  buildUiaScript,
  parseUiaOutput,
  readUiaContext,
  UIA_TIMEOUT_MS,
} = require("../../../src/helpers/cleanupContext/windowsUiaContext");

function encode(payload) {
  return `OWUIA:${Buffer.from(JSON.stringify(payload), "utf8").toString("base64")}`;
}

function fakeRun(result, calls = []) {
  return async (command, args, options) => {
    calls.push({ command, args, options });
    return result;
  };
}

test("the helper's single base64 JSON line is decoded, ignoring other output", () => {
  const parsed = parseUiaOutput(
    `WARNING: noise\r\n${encode({ ok: true, selectedText: "héllo ✓", before: "a", after: "b" })}\r\n`
  );
  assert.deepEqual(parsed, { ok: true, selectedText: "héllo ✓", before: "a", after: "b" });
});

test("a password field yields only the flag, never its text", () => {
  assert.deepEqual(
    parseUiaOutput(encode({ ok: true, isPassword: true, selectedText: "hunter2" })),
    {
      isPassword: true,
    }
  );
});

test("malformed output reads as unavailable", () => {
  assert.deepEqual(parseUiaOutput("OWUIA:!!!notbase64"), { ok: false, reason: "malformed" });
  assert.deepEqual(parseUiaOutput(""), { ok: false, reason: "malformed" });
  assert.deepEqual(parseUiaOutput(encode(["array"])), { ok: false, reason: "malformed" });
});

test("PowerShell gets the script on stdin with the paste helper's flags", async () => {
  const calls = [];
  await readUiaContext({
    platform: "win32",
    run: fakeRun({ success: true, stdout: encode({ ok: true }) }, calls),
    surroundingChars: 1234,
    terminalLines: 77,
    wantCursorText: true,
    wantTerminal: true,
    isTerminal: true,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "powershell.exe");
  assert.deepEqual(calls[0].args, [
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    "-",
  ]);
  assert.equal(calls[0].args.includes("-EncodedCommand"), false);
  assert.equal(calls[0].options.timeout, UIA_TIMEOUT_MS);
  assert.equal(UIA_TIMEOUT_MS, 3000);
  assert.match(calls[0].options.input, /UIAutomationClient/);
  assert.match(calls[0].options.input, /\b77\b/);
});

test("the script only interpolates clamped integers", () => {
  const script = buildUiaScript({
    surroundingChars: "1; Remove-Item C:\\",
    terminalLines: -5,
    wantCursorText: true,
    wantTerminal: true,
    isTerminal: true,
  });
  assert.doesNotMatch(script, /Remove-Item/);
  assert.match(script, /\$S = 4000\b/, "a non-number falls back to the default");
  assert.match(script, /\$L = 0\b/, "a negative count clamps to zero");
});

// `-Command -` reads stdin like an interactive prompt: a multi-line block runs
// only once a blank line closes it, so without one PowerShell exits silently.
test("the script ends with a blank line so stdin PowerShell runs it", () => {
  assert.match(buildUiaScript({ wantCursorText: true }), /\n\n$/);
});

test("a terminal reads its tail, not its whole scrollback", () => {
  const script = buildUiaScript({
    surroundingChars: 100,
    terminalLines: 400,
    wantCursorText: true,
    wantTerminal: true,
    isTerminal: true,
  });
  assert.match(script, /MoveEndpointByUnit\(\$EP::Start,\s*\$TU::Line,\s*-400\)/);
  assert.doesNotMatch(script, /DocumentRange\.GetText\(-1\)/);
});

test("a timeout or a failed helper reads as unavailable", async () => {
  assert.deepEqual(
    await readUiaContext({
      platform: "win32",
      run: fakeRun({ success: false, timedOut: true, stdout: "" }),
      wantCursorText: true,
    }),
    { ok: false, reason: "timeout" }
  );
  assert.deepEqual(
    await readUiaContext({
      platform: "win32",
      run: fakeRun({ success: false, stdout: "" }),
      wantCursorText: true,
    }),
    { ok: false, reason: "failed" }
  );
});

test("results are capped: selection, surrounding text and terminal lines", async () => {
  const tail = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\r\n");
  const result = await readUiaContext({
    platform: "win32",
    run: fakeRun({
      success: true,
      stdout: encode({
        ok: true,
        selectedText: "s".repeat(30000),
        before: "b".repeat(500),
        after: "a".repeat(500),
        terminalTail: tail,
      }),
    }),
    surroundingChars: 100,
    terminalLines: 3,
    wantCursorText: true,
    wantTerminal: true,
    isTerminal: true,
  });

  assert.equal(result.selectedText.length, 20000);
  assert.equal(result.before, "b".repeat(100), "the text nearest the caret is kept");
  assert.equal(result.after, "a".repeat(100));
  assert.equal(result.terminalTail, "line 47\nline 48\nline 49");
});

test("other platforms and an empty request do nothing", async () => {
  const calls = [];
  assert.deepEqual(
    await readUiaContext({ platform: "darwin", run: fakeRun({}, calls), wantCursorText: true }),
    {}
  );
  assert.deepEqual(await readUiaContext({ platform: "win32", run: fakeRun({}, calls) }), {});
  assert.equal(calls.length, 0);
});
