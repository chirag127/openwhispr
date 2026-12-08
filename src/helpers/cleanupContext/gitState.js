// Git state of the folder behind the dictation target: branch, changed file
// names and recent commit titles. Read-only, and without the optional index
// refresh lock, so a read never collides with the user's own git commands.
const childProcess = require("child_process");

const GIT_TIMEOUT_MS = 2500;
const MAX_CHANGED_FILES = 500;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

function createGitRunner({ execFile = childProcess.execFile, timeoutMs = GIT_TIMEOUT_MS } = {}) {
  return (dir, args) =>
    new Promise((resolve) => {
      execFile(
        "git",
        ["-C", dir, ...args],
        {
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: MAX_BUFFER_BYTES,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (error) resolve({ ok: false, missing: error.code === "ENOENT", stdout: "" });
          else resolve({ ok: true, stdout: String(stdout ?? "") });
        }
      );
    });
}

/** `status --porcelain=v1 -z` entries; a rename or copy's old path is skipped. */
function parsePorcelainZ(output) {
  const entries = String(output || "").split("\0");
  const files = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    files.push({ status: code.trim(), path: entry.slice(3) });
    if (code[0] === "R" || code[0] === "C" || code[1] === "R" || code[1] === "C") i += 1;
  }
  return files;
}

async function readGitState(dir, { run = createGitRunner(), commits = 10 } = {}) {
  if (!dir) return null;
  const top = await run(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const root = top.stdout.trim();
  if (!root) return null;

  const [branchResult, statusResult, logResult] = await Promise.all([
    run(root, ["branch", "--show-current"]),
    run(root, ["status", "--porcelain=v1", "-z", "--ignore-submodules=dirty"]),
    commits > 0
      ? run(root, ["log", "-n", String(commits), "--format=%s"])
      : Promise.resolve({ ok: true, stdout: "" }),
  ]);

  let branch = branchResult.ok ? branchResult.stdout.trim() : "";
  if (!branch) {
    const head = await run(root, ["rev-parse", "--short", "HEAD"]);
    const short = head.ok ? head.stdout.trim() : "";
    branch = short ? `(detached ${short})` : null;
  }

  return {
    root,
    branch,
    changedFiles: statusResult.ok
      ? parsePorcelainZ(statusResult.stdout).slice(0, MAX_CHANGED_FILES)
      : [],
    recentCommits: logResult.ok
      ? logResult.stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
      : [],
  };
}

module.exports = { GIT_TIMEOUT_MS, createGitRunner, parsePorcelainZ, readGitState };
