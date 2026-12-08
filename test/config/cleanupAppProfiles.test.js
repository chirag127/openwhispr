// Fork-only per-app cleanup profiles: match the target app, override "Also
// enhance" and add the user's own instructions.
const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/config/cleanupAppProfiles.ts");

test("normalize keeps valid profiles and repairs fields", async () => {
  const { normalizeCleanupAppProfiles, MAX_APP_INSTRUCTIONS_CHARS } = await load();
  const profiles = normalizeCleanupAppProfiles([
    {
      id: "a",
      label: "  Terminal ",
      match: { exe: " WindowsTerminal.EXE ", titleIncludes: "  pwsh " },
      enhance: "on",
      instructions: "x".repeat(MAX_APP_INSTRUCTIONS_CHARS + 50),
    },
    { id: "b", match: { exe: "code.exe" }, enhance: "bogus" },
    { id: "c", match: { exe: "C:\\bin\\evil.exe" } },
    { id: "d", match: {} },
    null,
    "nope",
    { id: "a", match: { exe: "dup.exe" } },
  ]);
  assert.equal(profiles.length, 3);
  assert.deepEqual(profiles[0], {
    id: "a",
    label: "Terminal",
    match: { exe: "windowsterminal.exe", titleIncludes: "pwsh" },
    enhance: "on",
    instructions: "x".repeat(MAX_APP_INSTRUCTIONS_CHARS),
  });
  assert.deepEqual(profiles[1], {
    id: "b",
    label: "code.exe",
    match: { exe: "code.exe" },
    enhance: "inherit",
    instructions: "",
  });
  assert.notEqual(profiles[2].id, "a", "a duplicate id gets a fresh one");
  assert.equal(profiles[2].match.exe, "dup.exe");
});

test("normalize accepts a JSON string and rejects anything else", async () => {
  const { normalizeCleanupAppProfiles } = await load();
  assert.deepEqual(
    normalizeCleanupAppProfiles('[{"id":"x","match":{"exe":"olk.exe"},"enhance":"off"}]').map(
      (p) => [p.id, p.enhance]
    ),
    [["x", "off"]]
  );
  assert.deepEqual(normalizeCleanupAppProfiles("{not json"), []);
  assert.deepEqual(normalizeCleanupAppProfiles(undefined), []);
  assert.deepEqual(normalizeCleanupAppProfiles({}), []);
});

test("the four seeds cover Windows Terminal, VS Code and both Outlooks", async () => {
  const { DEFAULT_CLEANUP_APP_PROFILES, normalizeCleanupAppProfiles } = await load();
  assert.deepEqual(
    DEFAULT_CLEANUP_APP_PROFILES.map((p) => p.match.exe),
    ["windowsterminal.exe", "code.exe", "olk.exe", "outlook.exe"]
  );
  assert.ok(DEFAULT_CLEANUP_APP_PROFILES.every((p) => p.enhance === "inherit"));
  assert.deepEqual(normalizeCleanupAppProfiles(DEFAULT_CLEANUP_APP_PROFILES), [
    ...DEFAULT_CLEANUP_APP_PROFILES,
  ]);
});

test("an exe plus title match beats an exe-only match; otherwise list order wins", async () => {
  const { matchCleanupAppProfile } = await load();
  const profiles = [
    {
      id: "any-term",
      label: "T",
      match: { exe: "windowsterminal.exe" },
      enhance: "inherit",
      instructions: "",
    },
    {
      id: "term-2",
      label: "T2",
      match: { exe: "windowsterminal.exe" },
      enhance: "on",
      instructions: "",
    },
    {
      id: "claude",
      label: "Claude",
      match: { exe: "windowsterminal.exe", titleIncludes: "claude" },
      enhance: "on",
      instructions: "",
    },
  ];
  assert.equal(
    matchCleanupAppProfile(profiles, {
      exeName: "WindowsTerminal.exe",
      windowTitle: "✳ Claude Code",
    }).id,
    "claude"
  );
  assert.equal(
    matchCleanupAppProfile(profiles, { exeName: "WindowsTerminal.exe", windowTitle: "pwsh" }).id,
    "any-term"
  );
  assert.equal(
    matchCleanupAppProfile(profiles, { exeName: "C:\\Program Files\\WindowsTerminal.exe" }).id,
    "any-term",
    "a full path matches by its file name"
  );
  assert.equal(matchCleanupAppProfile(profiles, { exeName: "code.exe" }), null);
  assert.equal(matchCleanupAppProfile(profiles, null), null);
  assert.equal(matchCleanupAppProfile(profiles, {}), null);
});

test("on and off override the global switch, inherit follows it", async () => {
  const { resolveCleanupEnhance } = await load();
  const profile = (enhance, instructions = "") => ({
    id: "p",
    label: "Outlook",
    match: { exe: "olk.exe" },
    enhance,
    instructions,
  });
  assert.deepEqual(resolveCleanupEnhance({ globalEnabled: true, profile: null }), {
    enhance: true,
  });
  assert.deepEqual(resolveCleanupEnhance({ globalEnabled: false, profile: null }), {
    enhance: false,
  });
  assert.equal(
    resolveCleanupEnhance({ globalEnabled: false, profile: profile("on") }).enhance,
    true
  );
  assert.equal(
    resolveCleanupEnhance({ globalEnabled: true, profile: profile("off") }).enhance,
    false
  );
  assert.equal(
    resolveCleanupEnhance({ globalEnabled: false, profile: profile("inherit") }).enhance,
    false
  );
  assert.deepEqual(
    resolveCleanupEnhance({ globalEnabled: false, profile: profile("off", "  Be brief. ") }),
    { enhance: false, appInstructions: { label: "Outlook", text: "Be brief." } },
    "instructions apply whenever they are present"
  );
});

test("capture is needed whenever any profile could turn enhance on", async () => {
  const { couldEnhance } = await load();
  assert.equal(couldEnhance(true, []), true);
  assert.equal(couldEnhance(false, []), false);
  assert.equal(
    couldEnhance(false, [
      { id: "p", label: "x", match: { exe: "x.exe" }, enhance: "on", instructions: "" },
    ]),
    true
  );
  assert.equal(
    couldEnhance(false, [
      { id: "p", label: "x", match: { exe: "x.exe" }, enhance: "off", instructions: "" },
    ]),
    false
  );
});

test("exe validation rejects paths and empty names", async () => {
  const { isValidProfileExe } = await load();
  assert.equal(isValidProfileExe("Code.exe"), true);
  assert.equal(isValidProfileExe("Slack"), true);
  assert.equal(isValidProfileExe(""), false);
  assert.equal(isValidProfileExe("   "), false);
  assert.equal(isValidProfileExe("C:\\x\\code.exe"), false);
  assert.equal(isValidProfileExe("a/b"), false);
  assert.equal(isValidProfileExe("a".repeat(300)), false);
});

test("enhance settings fall back to the fork defaults without writing anything", async () => {
  const { readCleanupEnhanceSettings, DEFAULT_CLEANUP_APP_PROFILES } = await load();
  const settings = readCleanupEnhanceSettings({});
  assert.equal(settings.enabled, true);
  assert.equal(settings.timeoutSeconds, 120);
  assert.equal(settings.maxTokens, 16384);
  assert.equal(settings.autoLearnTerms, true);
  assert.equal(settings.pasteSwapNotice, true);
  assert.deepEqual(Object.values(settings.sources), Array(8).fill(true));
  assert.deepEqual(settings.limits, {
    claudeMessages: 40,
    terminalLines: 400,
    historyCount: 20,
    recentCount: 10,
    recentMinutes: 60,
    surroundingChars: 4000,
    gitCommits: 10,
  });
  assert.deepEqual(settings.profiles, [...DEFAULT_CLEANUP_APP_PROFILES]);
});

test("stored enhance settings are clamped and honored", async () => {
  const { readCleanupEnhanceSettings } = await load();
  const settings = readCleanupEnhanceSettings({
    cleanupEnhanceEnabled: false,
    cleanupEnhanceTimeoutSeconds: 5,
    cleanupEnhanceMaxTokens: 999999,
    cleanupAutoLearnTerms: false,
    cleanupContextScreenshot: false,
    cleanupContextTerminalLines: 99999,
    cleanupContextRecentMinutes: 0,
    cleanupAppProfiles: [],
  });
  assert.equal(settings.enabled, false);
  assert.equal(settings.timeoutSeconds, 30);
  assert.equal(settings.maxTokens, 64000);
  assert.equal(settings.autoLearnTerms, false);
  assert.equal(settings.sources.screenshot, false);
  assert.equal(settings.sources.git, true);
  assert.equal(settings.limits.terminalLines, 5000);
  assert.equal(settings.limits.recentMinutes, 1);
  assert.deepEqual(settings.profiles, [], "an emptied list stays empty");
});

test("capture options: full sources when enhance can run, identity only for instructions", async () => {
  const { cleanupContextCaptureOptions, readCleanupEnhanceSettings } = await load();
  const on = readCleanupEnhanceSettings({});
  assert.deepEqual(
    cleanupContextCaptureOptions(on, { screenContextAllowed: true }).sources,
    on.sources
  );
  assert.equal(
    cleanupContextCaptureOptions(on, { screenContextAllowed: false }).sources.screenshot,
    false,
    "the screen-context policy turns the screenshot off"
  );

  const instructionsOnly = readCleanupEnhanceSettings({
    cleanupEnhanceEnabled: false,
    cleanupAppProfiles: [{ id: "o", match: { exe: "olk.exe" }, instructions: "Sign as C." }],
  });
  const identityOnly = cleanupContextCaptureOptions(instructionsOnly, {
    screenContextAllowed: true,
  });
  assert.ok(identityOnly);
  assert.deepEqual(Object.values(identityOnly.sources), Array(8).fill(false));

  const nothing = readCleanupEnhanceSettings({ cleanupEnhanceEnabled: false });
  assert.equal(cleanupContextCaptureOptions(nothing, { screenContextAllowed: true }), null);
});

const BUNDLE = {
  app: { hwnd: "1", exeName: "WindowsTerminal.exe", windowTitle: "pwsh", isTerminal: true },
  includeAppInfo: true,
  screenshot: { mediaType: "image/jpeg", data: "QUJD" },
  selectedText: "sel",
  terminalTail: "PS> ls",
  recentDictations: [],
  history: [],
  sourceStatus: {},
};

test("the request config carries context, image, budget and deadline when enhance is on", async () => {
  const { buildCleanupEnhanceConfig, readCleanupEnhanceSettings } = await load();
  const enhanceSettings = readCleanupEnhanceSettings({
    cleanupAppProfiles: [
      {
        id: "t",
        label: "Terminal",
        match: { exe: "windowsterminal.exe" },
        instructions: "Use pwsh.",
      },
    ],
  });
  const config = buildCleanupEnhanceConfig({
    enhanceSettings,
    captured: true,
    bundle: BUNDLE,
    imageAllowed: true,
    applyMaxTokens: true,
  });
  assert.equal(config.enhance, true);
  assert.equal(config.requestTimeoutSeconds, 120);
  assert.equal(config.maxTokens, 16384);
  assert.deepEqual(config.screenContext, BUNDLE.screenshot);
  assert.equal(config.enhanceContext.screenshot, "attached");
  assert.equal(config.enhanceContext.selectedText, "sel");
  assert.equal(config.enhanceContext.app.name, "WindowsTerminal.exe");
  assert.deepEqual(config.appInstructions, { label: "Terminal", text: "Use pwsh." });
  assert.doesNotThrow(() => structuredClone(config));
});

test("no image without permission, and no budget where the model's window is fixed", async () => {
  const { buildCleanupEnhanceConfig, readCleanupEnhanceSettings } = await load();
  const config = buildCleanupEnhanceConfig({
    enhanceSettings: readCleanupEnhanceSettings({}),
    captured: true,
    bundle: BUNDLE,
    imageAllowed: false,
    applyMaxTokens: false,
  });
  assert.equal(config.enhance, true);
  assert.equal("screenContext" in config, false);
  assert.equal(config.enhanceContext.screenshot, undefined);
  assert.equal("maxTokens" in config, false);
});

test("an app profile set to off drops the bundle but keeps its instructions", async () => {
  const { buildCleanupEnhanceConfig, readCleanupEnhanceSettings } = await load();
  const config = buildCleanupEnhanceConfig({
    enhanceSettings: readCleanupEnhanceSettings({
      cleanupAppProfiles: [
        {
          id: "t",
          label: "T",
          match: { exe: "windowsterminal.exe" },
          enhance: "off",
          instructions: "Hi.",
        },
      ],
    }),
    captured: true,
    bundle: BUNDLE,
    imageAllowed: true,
    applyMaxTokens: true,
  });
  assert.deepEqual(config, { appInstructions: { label: "T", text: "Hi." } });
});

test("app info captured only for matching is not sent", async () => {
  const { buildCleanupEnhanceConfig, readCleanupEnhanceSettings } = await load();
  const config = buildCleanupEnhanceConfig({
    enhanceSettings: readCleanupEnhanceSettings({ cleanupContextAppInfo: false }),
    captured: true,
    bundle: { ...BUNDLE, includeAppInfo: false },
    imageAllowed: false,
    applyMaxTokens: true,
  });
  assert.equal(config.enhanceContext.app, undefined);
});

test("a failed capture still enhances with the global switch; no capture means no enhance", async () => {
  const { buildCleanupEnhanceConfig, readCleanupEnhanceSettings } = await load();
  const enhanceSettings = readCleanupEnhanceSettings({});
  const failed = buildCleanupEnhanceConfig({
    enhanceSettings,
    captured: true,
    bundle: null,
    imageAllowed: true,
    applyMaxTokens: true,
  });
  assert.equal(failed.enhance, true);
  assert.equal(failed.screenContext, undefined);
  assert.deepEqual(
    buildCleanupEnhanceConfig({
      enhanceSettings,
      captured: false,
      bundle: null,
      imageAllowed: true,
    }),
    {}
  );
});
