const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

test("Windows listener distinguishes delivery input from deliberate hotkeys", {
  skip: process.platform !== "win32" && "requires the Windows SDK",
}, (t) => {
  const vswhere = path.join(process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)",
    "Microsoft Visual Studio/Installer/vswhere.exe");
  const installation = spawnSync(vswhere, ["-latest", "-products", "*", "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" });
  const root = installation.stdout?.trim();
  if (!root) {
    if (process.env.CI) assert.fail("Windows native regression requires MSVC Build Tools");
    t.skip("MSVC Build Tools unavailable");
    return;
  }
  const output = fs.mkdtempSync(path.join(os.tmpdir(), "ow-key-listener-test-"));
  t.after(() => fs.rmSync(output, { recursive: true, force: true }));
  const source = path.resolve(__dirname, "../native/windowsKeyListener.c");
  const exe = path.join(output, "listener-test.exe");
  const setup = path.join(root, "VC/Auxiliary/Build/vcvars64.bat");
  const build = path.join(output, "build.cmd");
  fs.writeFileSync(build, `@call "${setup}" >nul\r\n@if errorlevel 1 exit /b %errorlevel%\r\n@cl /nologo /W3 /O2 "${source}" /Fe:"${exe}" /Fo:listener-test.obj user32.lib\r\n`);
  const compile = spawnSync(process.env.ComSpec || "cmd.exe", ["/d", "/c", ".\\build.cmd"],
    { cwd: output, encoding: "utf8", timeout: 60000, windowsHide: true,
      env: { ...process.env, PATH: `${path.dirname(vswhere)};${process.env.PATH || process.env.Path || ""}` } });
  assert.equal(compile.status, 0, compile.stdout + compile.stderr);
  const run = spawnSync(exe, [], { encoding: "utf8", timeout: 10000, windowsHide: true });
  assert.equal(run.status, 0, JSON.stringify({ error: run.error?.message, signal: run.signal, stdout: run.stdout, stderr: run.stderr }));
});
