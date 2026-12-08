const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createGitRunner,
  classifyGitError,
  validateRepoUrl,
  GIT_ENV,
  buildGitEnv,
  SAFE_COMMIT_CONFIG,
} = require("../../../src/helpers/githubDataSync/git.js");

test("classifyGitError maps spawn errors and stderr to stable codes", () => {
  const enoent = Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
  assert.equal(classifyGitError(enoent, ""), "GIT_MISSING");
  assert.equal(classifyGitError(Object.assign(new Error("t"), { killed: true }), ""), "TIMEOUT");
  assert.equal(
    classifyGitError(null, "fatal: Unable to create '/x/.git/index.lock': File exists."),
    "LOCKED"
  );
  assert.equal(
    classifyGitError(
      null,
      "fatal: unable to access 'https://github.com/a/b.git/': The requested URL returned error: 403"
    ),
    "AUTH_FAILED"
  );
  assert.equal(
    classifyGitError(
      null,
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled"
    ),
    "AUTH_FAILED"
  );
  assert.equal(classifyGitError(null, "remote: Repository not found."), "AUTH_FAILED");
  assert.equal(
    classifyGitError(
      null,
      "fatal: unable to access 'https://github.com/': Could not resolve host: github.com"
    ),
    "NETWORK"
  );
  assert.equal(
    classifyGitError(
      null,
      " ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs"
    ),
    "PUSH_REJECTED"
  );
  assert.equal(classifyGitError(null, "fatal: something else"), "GIT_FAILED");
});

test("validateRepoUrl accepts GitHub https URLs only, never with credentials", () => {
  assert.equal(validateRepoUrl("https://github.com/chirag127/openwhispr-data.git"), null);
  assert.equal(validateRepoUrl("https://github.com/chirag127/openwhispr-data"), null);
  assert.equal(validateRepoUrl(""), "NOT_CONFIGURED");
  assert.equal(validateRepoUrl("   "), "NOT_CONFIGURED");
  assert.equal(validateRepoUrl("https://user:tok@github.com/a/b.git"), "INVALID_URL");
  assert.equal(validateRepoUrl("http://github.com/a/b.git"), "INVALID_URL");
  assert.equal(validateRepoUrl("https://example.com/a/b.git"), "INVALID_URL");
  assert.equal(validateRepoUrl("https://github.com/a"), "INVALID_URL");
  assert.equal(validateRepoUrl("--upload-pack=x"), "INVALID_URL");
  assert.equal(validateRepoUrl("C:/tmp/remote.git"), "INVALID_URL");
  assert.equal(validateRepoUrl("C:/tmp/remote.git", { allowLocal: true }), null);
});

test("the runner passes the non-interactive env, hides the window and keeps a timeout", async () => {
  const calls = [];
  const git = createGitRunner({
    cwd: "/repo",
    run: async (file, args, options) => {
      calls.push({ file, args, options });
      return { code: 0, stdout: "ok\n", stderr: "" };
    },
  });
  const result = await git(["status", "--porcelain"]);
  assert.equal(result.stdout, "ok\n");
  assert.equal(calls[0].file, "git");
  assert.deepEqual(calls[0].args, ["status", "--porcelain"]);
  assert.equal(calls[0].options.cwd, "/repo");
  assert.equal(calls[0].options.windowsHide, true);
  assert.equal(calls[0].options.timeout, 60000);
  assert.equal(calls[0].options.env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(calls[0].options.env.GCM_INTERACTIVE, "never");
  assert.equal(GIT_ENV.GIT_TERMINAL_PROMPT, "0");
});

test("a non-zero exit throws a classified error unless allowed", async () => {
  const git = createGitRunner({
    cwd: "/repo",
    run: async () => ({
      code: 128,
      stdout: "",
      stderr: "fatal: Could not resolve host: github.com",
    }),
  });
  await assert.rejects(
    git(["fetch", "origin"]),
    (err) => err.code === "NETWORK" && err.exitCode === 128
  );
  const allowed = await git(["rev-parse", "--verify", "x"], { allowFail: true });
  assert.equal(allowed.code, 128);
});

test("a missing git binary surfaces as GIT_MISSING", async () => {
  const git = createGitRunner({
    cwd: "/repo",
    run: async () => {
      throw Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" });
    },
  });
  await assert.rejects(git(["--version"]), (err) => err.code === "GIT_MISSING");
});

test("the default runner reports ENOENT for a binary that does not exist", async () => {
  const git = createGitRunner({ cwd: process.cwd(), gitPath: "git-does-not-exist-ow-test" });
  await assert.rejects(git(["--version"]), (err) => err.code === "GIT_MISSING");
});

test("git never sees API keys from the app's environment", async () => {
  const saved = { ...process.env };
  process.env.OPENAI_API_KEY = "sk-should-not-reach-git";
  process.env.ANTHROPIC_API_KEY = "sk-ant-nope";
  process.env.GIT_SSH_COMMAND = "ssh -i x";
  try {
    const calls = [];
    const git = createGitRunner({
      cwd: "/repo",
      run: async (file, args, options) => {
        calls.push(options);
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    await git(["status"]);
    const env = calls[0].env;
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.GIT_SSH_COMMAND, "ssh -i x", "GIT_* settings pass through");
    assert.equal(typeof (env.PATH ?? env.Path), "string");
    assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test("buildGitEnv keeps only what git and its credential helper need", () => {
  const env = buildGitEnv({
    Path: "C:/bin",
    SystemRoot: "C:/Windows",
    USERPROFILE: "C:/Users/me",
    APPDATA: "C:/Users/me/AppData/Roaming",
    GCM_TRACE: "0",
    GH_TOKEN: "ghp_x",
    OPENAI_API_KEY: "sk-x",
    RANDOM: "y",
  });
  assert.equal(env.Path, "C:/bin");
  assert.equal(env.SystemRoot, "C:/Windows");
  assert.equal(env.USERPROFILE, "C:/Users/me");
  assert.equal(env.APPDATA, "C:/Users/me/AppData/Roaming");
  assert.equal(env.GCM_TRACE, "0");
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.RANDOM, undefined);
  assert.equal(env.GCM_INTERACTIVE, "never");
});

test("commits in the generated repo never sign or run hooks", () => {
  assert.deepEqual(SAFE_COMMIT_CONFIG, ["-c", "commit.gpgsign=false", "-c", "core.hooksPath="]);
});
