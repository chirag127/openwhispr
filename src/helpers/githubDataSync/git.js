// Fork-only: runs the system git for GitHub data sync. It never prompts,
// never puts a token in a URL or file, and relies on the user's own
// credential helper (Git Credential Manager, gh auth setup-git, ...).

const { execFile } = require("child_process");

const GIT_TIMEOUT_MS = 60000;
const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
const MAX_BUFFER = 64 * 1024 * 1024;
// The generated repo never signs commits (a pinentry GUI could hang the pass)
// and never runs a global hook (which could read the environment).
const SAFE_COMMIT_CONFIG = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath="];

// What git, its credential helper (GCM, libsecret, osxkeychain) and ssh need.
// API keys the app loaded from .env never reach git or anything it runs.
const GIT_ENV_KEYS = new Set(
  [
    "PATH",
    "PATHEXT",
    "SystemRoot",
    "SystemDrive",
    "windir",
    "ComSpec",
    "HOME",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "ProgramData",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "CommonProgramFiles",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USER",
    "USERNAME",
    "LOGNAME",
    "LANG",
    "SSH_AUTH_SOCK",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "DBUS_SESSION_BUS_ADDRESS",
  ].map((key) => key.toUpperCase())
);
const GIT_ENV_PREFIXES = ["GIT_", "GCM_", "LC_", "XDG_"];

function buildGitEnv(source = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(source || {})) {
    if (typeof value !== "string") continue;
    const upper = key.toUpperCase();
    if (GIT_ENV_KEYS.has(upper) || GIT_ENV_PREFIXES.some((p) => upper.startsWith(p))) {
      env[key] = value;
    }
  }
  return { ...env, ...GIT_ENV };
}

function defaultRun(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { ...options, maxBuffer: MAX_BUFFER }, (error, stdout, stderr) => {
      if (error && (typeof error.code === "string" || error.killed)) {
        reject(Object.assign(error, { stderr: String(stderr || "") }));
        return;
      }
      resolve({
        code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
      });
    });
  });
}

/** Maps a spawn error and/or git's stderr to a GitHubSyncErrorCode. */
function classifyGitError(err, stderr) {
  if (err?.code === "ENOENT") return "GIT_MISSING";
  if (err?.killed || err?.code === "ETIMEDOUT" || err?.signal === "SIGTERM") return "TIMEOUT";
  const text = String(stderr || "");
  if (/index\.lock|\.lock': File exists|Unable to create .*\.lock/i.test(text)) return "LOCKED";
  if (
    /\[rejected\]|non-fast-forward|fetch first|failed to push some refs|Updates were rejected/i.test(
      text
    )
  ) {
    return "PUSH_REJECTED";
  }
  if (
    /Authentication failed|could not read Username|could not read Password|terminal prompts disabled|returned error: 40[13]|Permission denied|Repository not found|403 Forbidden|access denied/i.test(
      text
    )
  ) {
    return "AUTH_FAILED";
  }
  if (
    /Could not resolve host|Failed to connect|Connection (timed out|refused|reset)|Network is unreachable|unable to access|SSL|TLS|Operation timed out/i.test(
      text
    )
  ) {
    return "NETWORK";
  }
  return "GIT_FAILED";
}

/**
 * null when the URL is usable, else NOT_CONFIGURED or INVALID_URL. Only
 * https://github.com/<owner>/<repo>[.git] with no credentials is accepted;
 * `allowLocal` (tests only) also accepts a local path to a bare repository.
 */
function validateRepoUrl(url, { allowLocal = false } = {}) {
  if (typeof url !== "string" || !url.trim()) return "NOT_CONFIGURED";
  const value = url.trim();
  if (value.startsWith("-")) return "INVALID_URL";
  if (allowLocal && !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return "INVALID_URL";
  }
  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com") {
    return "INVALID_URL";
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.port) {
    return "INVALID_URL";
  }
  if (!/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?(\.git)?\/?$/.test(parsed.pathname)) {
    return "INVALID_URL";
  }
  return null;
}

function gitError(code, { exitCode = null, cause } = {}) {
  return Object.assign(new Error(`git failed: ${code}`), { code, exitCode, cause });
}

/**
 * Returns git(args, {allowFail, timeout}) → {code, stdout, stderr}. A non-zero
 * exit throws an error whose `code` is classified, unless allowFail is set.
 * Errors carry codes and exit codes only, never stdout.
 */
function createGitRunner({ run = defaultRun, cwd, gitPath = "git" } = {}) {
  return async function git(args, { allowFail = false, timeout = GIT_TIMEOUT_MS, cwd: at } = {}) {
    const options = {
      cwd: at || cwd,
      windowsHide: true,
      timeout,
      env: buildGitEnv(process.env),
    };
    let result;
    try {
      result = await run(gitPath, args, options);
    } catch (err) {
      throw gitError(classifyGitError(err, err?.stderr), { cause: err?.code });
    }
    if (result.code !== 0 && !allowFail) {
      throw gitError(classifyGitError(null, result.stderr), { exitCode: result.code });
    }
    return result;
  };
}

module.exports = {
  GIT_ENV,
  GIT_TIMEOUT_MS,
  SAFE_COMMIT_CONFIG,
  buildGitEnv,
  createGitRunner,
  classifyGitError,
  validateRepoUrl,
};
