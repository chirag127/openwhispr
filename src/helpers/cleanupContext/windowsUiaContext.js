// Reads the text around the caret, the selection and, for a terminal, the
// last lines of its buffer through Windows UI Automation. Runs a PowerShell
// script (passed on stdin, never as an encoded argument) so no native helper
// has to be rebuilt. A password field yields only the flag, never its text.
// `-Command -` parses stdin like an interactive prompt: a multi-line block
// runs only once a blank line closes it, so the script must end with one.
const { spawn } = require("child_process");

const UIA_TIMEOUT_MS = 3000;
const OUTPUT_PREFIX = "OWUIA:";
const DEFAULT_SURROUNDING_CHARS = 4000;
const DEFAULT_TERMINAL_LINES = 400;
const MAX_SURROUNDING_CHARS = 50000;
const MAX_TERMINAL_LINES = 5000;
const MAX_SELECTION_CHARS = 20000;
const MAX_TERMINAL_CHARS = 80000;
const POWERSHELL_ARGS = [
  "-NoProfile",
  "-NonInteractive",
  "-ExecutionPolicy",
  "Bypass",
  "-Command",
  "-",
];

function clampInt(value, fallback, max) {
  const number = Number(value);
  if (typeof value !== "number" || !Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(max, Math.floor(number)));
}

/** Only clamped integers and fixed text reach the script. */
function buildUiaScript({
  surroundingChars = DEFAULT_SURROUNDING_CHARS,
  terminalLines = DEFAULT_TERMINAL_LINES,
  wantCursorText = false,
  wantTerminal = false,
  isTerminal = false,
} = {}) {
  const chars = clampInt(surroundingChars, DEFAULT_SURROUNDING_CHARS, MAX_SURROUNDING_CHARS);
  const lines = clampInt(terminalLines, DEFAULT_TERMINAL_LINES, MAX_TERMINAL_LINES);
  const readCursor = wantCursorText === true;
  const readTail = wantTerminal === true && isTerminal === true && lines > 0;

  const cursorBlock = readCursor
    ? `
    if ($sel) {
      try { $t = $sel.GetText(${MAX_SELECTION_CHARS}); if ($t) { $r.selectedText = $t } } catch {}
      if ($S -gt 0) {
        try {
          $b = $sel.Clone()
          $b.MoveEndpointByRange($EP::End, $sel, $EP::Start)
          [void]$b.MoveEndpointByUnit($EP::Start, $TU::Character, -$S)
          $r.before = $b.GetText($S)
        } catch {}
        try {
          $a = $sel.Clone()
          $a.MoveEndpointByRange($EP::Start, $sel, $EP::End)
          [void]$a.MoveEndpointByUnit($EP::End, $TU::Character, $S)
          $r.after = $a.GetText($S)
        } catch {}
      }
    }`
    : "";

  // The tail is a range moved back from the end, so a long scrollback is never
  // copied whole.
  const tailBlock = readTail
    ? `
    try {
      if ($sel) { $e = $sel.Clone(); $e.MoveEndpointByRange($EP::Start, $sel, $EP::End) }
      else { $e = $tp.DocumentRange.Clone(); $e.MoveEndpointByRange($EP::Start, $e, $EP::End) }
      [void]$e.MoveEndpointByUnit($EP::Start, $TU::Line, -${lines})
      $r.terminalTail = $e.GetText(${MAX_TERMINAL_CHARS})
    } catch {}`
    : "";

  const valueBlock = readCursor
    ? `
    $vp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
      try { $v = $vp.Current.Value; if ($v) { $r.value = $v } } catch {}
    }`
    : "";

  return `$ErrorActionPreference = 'Stop'
$S = ${chars}
$L = ${lines}
$r = @{ ok = $false }
try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  $el = [System.Windows.Automation.AutomationElement]::FocusedElement
  if ($null -eq $el) {
    $r.reason = 'no-focus'
  } elseif ($el.Current.IsPassword) {
    $r = @{ ok = $true; isPassword = $true }
  } else {
    $r.ok = $true
    $EP = [System.Windows.Automation.Text.TextPatternRangeEndpoint]
    $TU = [System.Windows.Automation.Text.TextUnit]
    $tp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
      $sel = $null
      try { $sels = $tp.GetSelection(); if ($sels.Length -gt 0) { $sel = $sels[0] } } catch {}${cursorBlock}${tailBlock}
    } else {${valueBlock}
    }
  }
} catch {
  $r = @{ ok = $false; reason = 'error' }
}
$j = $r | ConvertTo-Json -Compress
[Console]::Out.WriteLine('${OUTPUT_PREFIX}' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)))

`;
}

/** The helper prints one base64 JSON line; anything else reads as malformed. */
function parseUiaOutput(stdout) {
  const malformed = { ok: false, reason: "malformed" };
  const line = String(stdout || "")
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(OUTPUT_PREFIX));
  if (!line) return malformed;
  const encoded = line.slice(OUTPUT_PREFIX.length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return malformed;
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
  } catch {
    return malformed;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return malformed;
  if (parsed.isPassword === true) return { isPassword: true };
  const result = { ok: parsed.ok === true };
  if (typeof parsed.reason === "string") result.reason = parsed.reason;
  for (const key of ["selectedText", "before", "after", "value", "terminalTail"]) {
    if (typeof parsed[key] === "string" && parsed[key].length > 0) result[key] = parsed[key];
  }
  return result;
}

function runPowerShell(command, args, { input = "", timeout = UIA_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch {
      resolve({ success: false, timedOut: false, stdout: "" });
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (success, timedOut = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ success, timedOut, stdout });
    };
    child.stdout?.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr?.on("data", () => {});
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(false, true);
    }, timeout);
  });
}

function lastLines(text, count) {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "").split("\n");
  return lines.slice(Math.max(0, lines.length - count)).join("\n");
}

async function readUiaContext({
  platform = process.platform,
  run = runPowerShell,
  surroundingChars = DEFAULT_SURROUNDING_CHARS,
  terminalLines = DEFAULT_TERMINAL_LINES,
  wantCursorText = false,
  wantTerminal = false,
  isTerminal = false,
} = {}) {
  if (platform !== "win32") return {};
  if (wantCursorText !== true && wantTerminal !== true) return {};

  const chars = clampInt(surroundingChars, DEFAULT_SURROUNDING_CHARS, MAX_SURROUNDING_CHARS);
  const lines = clampInt(terminalLines, DEFAULT_TERMINAL_LINES, MAX_TERMINAL_LINES);
  const script = buildUiaScript({
    surroundingChars: chars,
    terminalLines: lines,
    wantCursorText,
    wantTerminal,
    isTerminal,
  });
  const result = await run("powershell.exe", POWERSHELL_ARGS, {
    input: script,
    timeout: UIA_TIMEOUT_MS,
  });
  if (result?.timedOut) return { ok: false, reason: "timeout" };
  if (!result?.success) return { ok: false, reason: "failed" };

  const parsed = parseUiaOutput(result.stdout);
  if (parsed.isPassword || !parsed.ok) return parsed;

  const capped = { ok: true };
  if (wantCursorText) {
    if (parsed.selectedText)
      capped.selectedText = parsed.selectedText.slice(0, MAX_SELECTION_CHARS);
    // The text nearest the caret is what matters, so each side keeps that end.
    const before = parsed.before ?? parsed.value;
    if (before && chars > 0) capped.before = before.slice(-chars);
    if (parsed.after && chars > 0) capped.after = parsed.after.slice(0, chars);
  }
  if (wantTerminal && parsed.terminalTail && lines > 0) {
    capped.terminalTail = lastLines(parsed.terminalTail, lines).slice(-MAX_TERMINAL_CHARS);
  }
  return capped;
}

module.exports = {
  UIA_TIMEOUT_MS,
  MAX_SELECTION_CHARS,
  MAX_TERMINAL_CHARS,
  buildUiaScript,
  parseUiaOutput,
  readUiaContext,
};
