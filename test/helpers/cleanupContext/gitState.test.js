const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const {
  createGitRunner,
  parsePorcelainZ,
  readGitState,
  GIT_TIMEOUT_MS,
} = require("../../../src/helpers/cleanupContext/gitState");

function fakeExecFile(responses, calls = []) {
  return (command, args, options, callback) => {
    calls.push({ command, args, options });
    const key = args.slice(2).join(" ");
    const response = responses[key] ?? responses["*"] ?? { stdout: "" };
    process.nextTick(() => {
      if (response.error) callback(response.error, "", "");
      else callback(null, response.stdout, "");
    });
  };
}

test("porcelain -z output is parsed, with a rename's old path skipped", () => {
  assert.deepEqual(parsePorcelainZ("M  a.js\0R  new.js\0old.js\0?? dir/f.txt\0"), [
    { status: "M", path: "a.js" },
    { status: "R", path: "new.js" },
    { status: "??", path: "dir/f.txt" },
  ]);
  assert.deepEqual(parsePorcelainZ(""), []);
});

test("git runs without optional locks or prompts, hidden, with a timeout", async () => {
  const calls = [];
  const run = createGitRunner({
    execFile: fakeExecFile({ "*": { stdout: "x\n" } }, calls),
  });

  await run("C:\\repo", ["status"]);

  assert.equal(calls[0].command, "git");
  assert.deepEqual(calls[0].args, ["-C", "C:\\repo", "status"]);
  assert.equal(calls[0].options.env.GIT_OPTIONAL_LOCKS, "0");
  assert.equal(calls[0].options.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.timeout, GIT_TIMEOUT_MS);
  assert.equal(GIT_TIMEOUT_MS, 2500);
});

test("branch, changed files and commit titles are read", async () => {
  const calls = [];
  const run = createGitRunner({
    execFile: fakeExecFile(
      {
        "rev-parse --show-toplevel": { stdout: "C:/repo\n" },
        "branch --show-current": { stdout: "main\n" },
        "status --porcelain=v1 -z --ignore-submodules=dirty": { stdout: " M src/a.js\0" },
        "log -n 3 --format=%s": { stdout: "feat: one\nfix: two\n" },
      },
      calls
    ),
  });

  const state = await readGitState("C:\\repo\\src", { run, commits: 3 });

  assert.deepEqual(state, {
    root: "C:/repo",
    branch: "main",
    changedFiles: [{ status: "M", path: "src/a.js" }],
    recentCommits: ["feat: one", "fix: two"],
  });
  assert.ok(calls.every((call) => call.args[1] === "C:/repo" || call.args[1] === "C:\\repo\\src"));
});

test("a missing git or a folder outside any repo gives null", async () => {
  const missing = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
  assert.equal(
    await readGitState("C:\\x", {
      run: createGitRunner({ execFile: fakeExecFile({ "*": { error: missing } }) }),
    }),
    null
  );
  const notRepo = Object.assign(new Error("not a git repository"), { code: 128 });
  assert.equal(
    await readGitState("C:\\x", {
      run: createGitRunner({ execFile: fakeExecFile({ "*": { error: notRepo } }) }),
    }),
    null
  );
  assert.equal(await readGitState("", {}), null);
});

test("a detached HEAD reports the short commit instead of a branch", async () => {
  const run = createGitRunner({
    execFile: fakeExecFile({
      "rev-parse --show-toplevel": { stdout: "/r\n" },
      "branch --show-current": { stdout: "\n" },
      "rev-parse --short HEAD": { stdout: "abc1234\n" },
      "status --porcelain=v1 -z --ignore-submodules=dirty": { stdout: "" },
      "log -n 10 --format=%s": { stdout: "" },
    }),
  });

  const state = await readGitState("/r", { run });
  assert.equal(state.branch, "(detached abc1234)");
});

function hasGit() {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test(
  "a real repository is read end to end",
  { skip: !hasGit() && "git not installed" },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ow-git-state-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const git = (...args) =>
      execFileSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args],
        { cwd: dir, stdio: "pipe" }
      );
    git("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
    git("add", "a.txt");
    git("commit", "-q", "-m", "first commit");
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "new\n");

    const state = await readGitState(dir, { commits: 5 });

    assert.equal(state.branch, "main");
    assert.deepEqual(state.recentCommits, ["first commit"]);
    assert.deepEqual(state.changedFiles.map((f) => f.path).sort(), ["a.txt", "b.txt"]);
    assert.equal(
      fs.existsSync(path.join(dir, ".git", "index.lock")),
      false,
      "a read leaves no lock behind"
    );
  }
);
