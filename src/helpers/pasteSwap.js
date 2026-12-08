// Fork-only: after a cleaned paste, swap the pasted text for the speaker's raw
// words (and back) by backspacing over it and pasting again. Windows only: it
// needs the captured target window to still be in front, which --detect-only of
// the fast-paste helper reports. Ctrl+Z is never used — editors undo in their
// own units, so it could take more or less than the paste.
const { spawn } = require("child_process");
const { applySmartSpacing } = require("./smartSpacing");
const { parseWindowHandle } = require("./windowsPasteTarget");

const PASTE_SWAP_TTL_MS = 15000;
const PASTE_SWAP_MIN_TTL_MS = 1000;
const PASTE_SWAP_MAX_TTL_MS = 60000;
// Backspacing over more than this is slow and risks running past the paste.
const PASTE_SWAP_MAX_CHARS = 2000;
const DETECT_TIMEOUT_MS = 700;
const BACKSPACE_TIMEOUT_MS = 5000;
// The swap hotkey is still held when it fires; a backspace sent under Ctrl
// deletes a word, so the helper waits this long for the modifiers to lift.
const MODIFIER_RELEASE_WAIT_MS = 1500;

/**
 * Backspaces that remove `text` from a field: one per code point, CRLF as one.
 * Win32 edit controls and conhost delete a code point per Backspace, not a
 * whole grapheme cluster (a ZWJ emoji takes several).
 */
function countBackspaces(text) {
  if (typeof text !== "string" || text.length === 0) return 0;
  return Array.from(text.replace(/\r\n/g, "\n")).length;
}

function refusal(reason) {
  return { success: false, reason, hotkeyRegistered: false };
}

function clampTtl(ttlMs) {
  const value = Number(ttlMs);
  if (!Number.isFinite(value)) return PASTE_SWAP_TTL_MS;
  return Math.min(PASTE_SWAP_MAX_TTL_MS, Math.max(PASTE_SWAP_MIN_TTL_MS, Math.round(value)));
}

function runHidden(command, args, { input, timeout }) {
  return new Promise((resolve) => {
    let stdout = "";
    let settled = false;
    let child;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout });
    };
    try {
      child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve({ code: -1, stdout });
      return;
    }
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(-1);
    }, timeout);
    child.stdout?.on("data", (chunk) => (stdout += chunk.toString()));
    child.on("error", () => finish(-1));
    child.on("close", (code) => finish(code));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

/** The window in front now, as the hex handle --detect-only prints, or null. */
function createForegroundDetector(clipboardManager) {
  return async () => {
    const binary = clipboardManager?.resolveWindowsFastPasteBinary?.();
    if (!binary) return null;
    const { code, stdout } = await runHidden(binary, ["--detect-only"], {
      timeout: DETECT_TIMEOUT_MS,
    });
    return code === 0 ? (stdout.match(/TARGET\s+(\S+)/)?.[1] ?? null) : null;
  };
}

// Same PowerShell flags as ClipboardManager.pasteWithPowerShell; the script goes
// on stdin so no encoded command is ever passed.
async function sendBackspacesWithPowerShell(count) {
  const n = Math.max(0, Math.floor(count));
  if (n === 0) return;
  const script = [
    "[void][System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms')",
    `$deadline = [DateTime]::Now.AddMilliseconds(${MODIFIER_RELEASE_WAIT_MS})`,
    "while (([System.Windows.Forms.Control]::ModifierKeys -ne 'None') -and ([DateTime]::Now -lt $deadline)) { Start-Sleep -Milliseconds 25 }",
    "if ([System.Windows.Forms.Control]::ModifierKeys -ne 'None') { exit 3 }",
    `[System.Windows.Forms.SendKeys]::SendWait('{BS ${n}}')`,
    "exit 0",
    "",
  ].join("\n");
  const { code } = await runHidden(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      "-",
    ],
    { input: script, timeout: BACKSPACE_TIMEOUT_MS + MODIFIER_RELEASE_WAIT_MS }
  );
  if (code !== 0) {
    throw Object.assign(new Error("Backspace keystrokes failed"), {
      code: code === 3 ? "MODIFIERS_HELD" : "BACKSPACE_FAILED",
    });
  }
}

function electronShortcuts() {
  const { globalShortcut } = require("electron");
  return {
    register: (accelerator, callback) => {
      try {
        return globalShortcut.register(accelerator, callback);
      } catch {
        return false;
      }
    },
    unregister: (accelerator) => {
      try {
        globalShortcut.unregister(accelerator);
      } catch {
        // An accelerator Electron refused to register can't be unregistered.
      }
    },
  };
}

/**
 * The armed swap for the latest paste. Main records each paste itself, with
 * the exact text that went out; the renderer only arms it with the raw words.
 */
function createPasteSwapManager({
  clipboardManager,
  platform = process.platform,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  detectForeground = createForegroundDetector(clipboardManager),
  sendBackspaces = sendBackspacesWithPowerShell,
  shortcuts = null,
  onResult = () => {},
  log = () => {},
} = {}) {
  let generation = 0;
  let record = null;
  let armed = null;
  let busy = false;
  let shortcutApi = shortcuts;
  const getShortcuts = () => (shortcutApi ??= electronShortcuts());

  const releaseHotkey = () => {
    if (armed?.hotkey) getShortcuts().unregister(armed.hotkey);
  };

  const disarm = () => {
    if (!armed) return;
    clearTimer(armed.timer);
    releaseHotkey();
    armed = null;
  };

  const invalidate = () => {
    disarm();
    record = null;
  };

  const isFresh = () => record !== null && now() - record.at <= PASTE_SWAP_TTL_MS;

  const recordPaste = ({ text, pastedText, target } = {}) => {
    disarm();
    generation += 1;
    record =
      typeof pastedText === "string" && pastedText.length > 0
        ? {
            generation,
            at: now(),
            target: target?.kind === "win-hwnd" && target.id ? target : null,
            text: typeof text === "string" ? text : pastedText,
            cleanedPasted: pastedText,
          }
        : null;
  };

  const runHotkey = () => {
    void execute({ source: "hotkey" }).then((result) => onResult({ ...result, source: "hotkey" }));
  };

  const arm = async (payload) => {
    if (platform !== "win32") return refusal("unsupported-platform");
    if (!payload || typeof payload !== "object" || typeof payload.rawText !== "string") {
      return refusal("invalid");
    }
    if (!isFresh()) return refusal("stale");
    if (armed?.generation === record.generation) return armed.result;
    const { rawText } = payload;
    if (!record.target) return refusal("no-target");
    const rawPasted = applySmartSpacing(rawText);
    if (
      rawText.trim() === "" ||
      rawPasted.length > PASTE_SWAP_MAX_CHARS ||
      record.cleanedPasted.length > PASTE_SWAP_MAX_CHARS
    ) {
      return refusal(rawText.trim() === "" ? "invalid" : "too-long");
    }
    if (record.target.isTerminal && /[\r\n]/.test(rawPasted + record.cleanedPasted)) {
      return refusal("multiline-terminal");
    }

    const hotkey = typeof payload.hotkey === "string" ? payload.hotkey.trim() : "";
    const hotkeyRegistered = hotkey !== "" && getShortcuts().register(hotkey, runHotkey) === true;
    const ttlMs = clampTtl(payload.ttlMs);
    const armedGeneration = record.generation;
    armed = {
      generation: armedGeneration,
      hotkey: hotkeyRegistered ? hotkey : null,
      rawPasted,
      now: "cleaned",
      result: { success: true, hotkeyRegistered },
      timer: setTimer(() => {
        if (armed?.generation === armedGeneration) invalidate();
      }, ttlMs),
    };
    log("Paste swap armed", { hotkeyRegistered, rawChars: rawPasted.length });
    return armed.result;
  };

  const execute = async () => {
    const current = armed;
    if (!current || !record || record.generation !== current.generation || !isFresh()) {
      if (current) invalidate();
      return { success: false, now: current?.now ?? "cleaned", reason: "stale" };
    }
    if (busy) return { success: false, now: current.now, reason: "busy" };
    busy = true;
    try {
      return await clipboardManager.runClipboardOperation(async () => {
        const target = record.target;
        const front = await detectForeground().catch(() => null);
        const wanted = parseWindowHandle(target.id);
        if (front == null || wanted === null || parseWindowHandle(front) !== wanted) {
          return { success: false, now: current.now, reason: "focus-changed" };
        }
        const showingRaw = current.now === "raw";
        const removeText = showingRaw ? current.rawPasted : record.cleanedPasted;
        const nextText = showingRaw ? record.cleanedPasted : current.rawPasted;
        try {
          await sendBackspaces(countBackspaces(removeText));
          const pasteResult = await clipboardManager._pasteText(nextText, {
            targetWindow: target.id,
          });
          await pasteResult?.restoreComplete;
          if (pasteResult?.pasted === false) throw new Error("Paste was held back");
        } catch (error) {
          log("Paste swap failed", { code: error?.code || "PASTE_FAILED" });
          const failedAt = current.now;
          invalidate();
          return { success: false, now: failedAt, reason: "paste-failed" };
        }
        current.now = showingRaw ? "cleaned" : "raw";
        return { success: true, now: current.now };
      });
    } finally {
      busy = false;
    }
  };

  return { recordPaste, arm, execute, disarm, invalidate };
}

module.exports = {
  countBackspaces,
  createPasteSwapManager,
  PASTE_SWAP_MAX_CHARS,
  PASTE_SWAP_TTL_MS,
};
