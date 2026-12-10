// Focused tests for the Unified dictation subcomponents: model/effort presets,
// inputs (policy, Wayland, macOS permission, shared context toggles), sectioned
// prompt editor (edit, reset, locked outputFormat), and status line.
const test = require("node:test");
const assert = require("node:assert/strict");
const React = require("react");
const { mountSettingsPanel } = require("../lib/settingsPanelHarness");
const { managedPolicy } = require("../helpers/harness/policyFixtures");

const copy = "settingsPage.unifiedDictation";
const unmanaged = { status: "unmanaged", policy: null };
const baseSecrets = {
  onePassDictation: true,
  onePassModel: "dictation",
  onePassReasoningEffort: "low",
  onePassScreenContext: true,
  onePassInputAppInfo: true,
  onePassRecentDictations: 3,
  onePassFallbackToStt: true,
  onePassPromptSections: {},
  onePassLastResult: null,
  useLocalWhisper: false,
  cloudTranscriptionMode: "byok",
  cleanupMode: "providers",
  cleanupProvider: "custom",
  cleanupCloudBaseUrl: "http://127.0.0.1:8787/v1",
};

test("OnePassModelPicker writes preset model+effort and accepts custom model text", async (t) => {
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassModelPicker.tsx",
    props: { onOpenCleanup() {} },
    secrets: baseSecrets,
    policy: unmanaged,
  });
  const selects = () => panel.find((n) => typeof n.props?.onValueChange === "function");
  assert.equal(selects()[0].props.value, "default");
  await React.act(async () => selects()[0].props.onValueChange("neonMedium"));
  assert.equal(panel.state().onePassModel, "gemini-4-neon");
  assert.equal(panel.state().onePassReasoningEffort, "medium");

  await React.act(async () => selects()[0].props.onValueChange("custom"));
  const input = () =>
    panel.find((n) => typeof n.props?.onChange === "function" && n.props?.dir === "ltr")[0];
  assert.ok(input(), "custom model input appears");
  await React.act(async () => input().props.onChange({ target: { value: " my-model " } }));
  await React.act(async () => input().props.onBlur());
  assert.equal(panel.state().onePassModel, "my-model");
  assert.equal(selects().length, 2, "effort select appears under Custom");
  await React.act(async () => selects()[1].props.onValueChange("__auto__"));
  assert.equal(panel.state().onePassReasoningEffort, "");
});

test("OnePassInputsPanel respects policy, Wayland, macOS permission and shared toggles", async (t) => {
  const protection = [];
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassInputsPanel.tsx",
    props: { host: "127.0.0.1:8787" },
    secrets: baseSecrets,
    policy: unmanaged,
    electronAPI: {
      getPlatform: () => "darwin",
      checkScreenRecordingAccess: async () => ({
        granted: false,
        status: "denied",
        supported: true,
        needsRelaunch: false,
      }),
      setScreenContextEnabled: async (v) => protection.push(v),
    },
  });
  const toggle = (id) => panel.find((n) => n.props?.ariaLabel === `${copy}.inputs.${id}.label`)[0];

  // Every switch on the inputs panel has an ariaLabel.
  for (const sw of panel.find(
    (n) => typeof n.props?.onChange === "function" && "checked" in n.props
  )) {
    assert.ok(sw.props.ariaLabel);
  }
  assert.equal(
    panel.find((n) => n.props?.title === "dictationAgent.screenContext.permissionTitle").length,
    1,
    "macOS without permission renders PermissionCard"
  );

  // Shared fork cleanup-context toggles mutate the existing cleanupContext* keys.
  await React.act(async () => toggle("cursorText").props.onChange(false));
  await React.act(async () => toggle("git").props.onChange(false));
  assert.equal(panel.state().cleanupContextCursorText, false);
  assert.equal(panel.state().cleanupContextGit, false);

  // Screenshot toggle syncs content protection.
  await React.act(async () => toggle("screenshot").props.onChange(false));
  assert.equal(panel.state().onePassScreenContext, false);
  assert.deepEqual(protection, [false]);
  await React.act(async () => toggle("screenshot").props.onChange(true));

  // Managed policy disables screenshot and shows managedByOrg.
  // managedPolicy() takes no features; switch screen capture off on its result.
  const blocked = managedPolicy();
  blocked.features = { ...blocked.features, screenContextEnabled: false };
  await panel.setPolicy({ status: "managed", appVersion: "1.12.5", policy: blocked });
  assert.equal(toggle("screenshot").props.disabled, true);
  assert.equal(toggle("screenshot").props.checked, false);
  assert.ok(panel.find((n) => n.props?.description === "common.managedByOrg").length >= 1);
});

test("OnePassInputsPanel disables screenshot on unsupported systems (Wayland)", async (t) => {
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassInputsPanel.tsx",
    props: { host: "127.0.0.1:8787" },
    secrets: baseSecrets,
    policy: unmanaged,
    electronAPI: {
      getPlatform: () => "linux",
      checkScreenRecordingAccess: async () => ({
        granted: false,
        status: "unsupported",
        supported: false,
      }),
    },
  });
  const shot = panel.find((n) => n.props?.ariaLabel === `${copy}.inputs.screenshot.label`)[0];
  assert.equal(shot.props.disabled, true);
  assert.ok(panel.find((n) => n.props?.description === `${copy}.inputs.unsupported`).length >= 1);
});

test("SectionedPromptEditor edits and resets sections while keeping outputFormat locked", async (t) => {
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/SectionedPromptEditor.tsx",
    props: {},
    secrets: baseSecrets,
    policy: unmanaged,
  });
  // Four editable SectionBlocks + locked <pre> for outputFormat.
  const blocks = () => panel.find((n) => typeof n.props?.onSave === "function");
  assert.equal(blocks().length, 4);
  assert.deepEqual(
    blocks().map((b) => b.props.id),
    ["rules", "enhance", "audio", "screenshot"]
  );
  assert.equal(blocks()[0].props.note, `${copy}.prompt.inherited`);
  assert.equal(panel.find((n) => n.type === "pre").length, 1);

  await React.act(async () => blocks()[0].props.onSave("Custom rules {{appName}}"));
  assert.equal(panel.state().onePassPromptSections.rules, "Custom rules {{appName}}");
  assert.equal(blocks()[0].props.edited, true);
  assert.equal(blocks()[0].props.note, undefined);

  await React.act(async () => blocks()[0].props.onReset());
  assert.equal(panel.state().onePassPromptSections.rules, undefined);
  assert.equal(blocks()[0].props.edited, false);
});

test("OnePassStatus renders active, fellBack, failed and inactive reasons with Fix", async (t) => {
  const fixes = [];
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassStatus.tsx",
    props: { onFix: (target) => fixes.push(target) },
    secrets: baseSecrets,
    policy: unmanaged,
  });
  const textOf = () =>
    panel.find((n) => typeof n.props?.children === "string").map((n) => n.props.children);

  assert.ok(textOf().includes(`${copy}.status.active`));

  await panel.setStore({
    onePassLastResult: { at: 1700000000000, outcome: "fellBack", code: "HTTP_500" },
  });
  assert.ok(textOf().some((s) => s.startsWith(`${copy}.status.fellBack`)));

  await panel.setStore({
    onePassLastResult: { at: 1700000000000, outcome: "failed", code: "LLM_REQUEST_TIMEOUT" },
  });
  assert.ok(textOf().some((s) => s.startsWith(`${copy}.status.failed`)));

  await panel.setStore({ cleanupMode: "openwhispr", onePassLastResult: null });
  assert.ok(textOf().includes(`${copy}.status.inactive.cleanupNotCustom`));
  const fixBtn = panel.find((n) => n.props?.children === `${copy}.status.fix`)[0];
  await React.act(async () => fixBtn.props.onClick());
  assert.deepEqual(fixes, [{ kind: "cleanup" }]);

  await panel.setStore({ cleanupMode: "providers", cloudTranscriptionMode: "openwhispr" });
  assert.ok(textOf().includes(`${copy}.status.inactive.openwhisprStt`));
  const sttFixBtn = panel.find((n) => n.props?.children === `${copy}.status.fix`)[0];
  await React.act(async () => sttFixBtn.props.onClick());
  assert.deepEqual(fixes, [{ kind: "cleanup" }, { kind: "speechToText" }]);
});

test("OnePassStatus covers every pre-recording reason with icon, copy and Fix target", async (t) => {
  const fixes = [];
  const clean = {
    ...baseSecrets,
    cloudTranscriptionProvider: "groq",
    cloudTranscriptionModel: "whisper-large-v3-turbo",
    deepgramApiKey: "",
    openaiApiKey: "",
    enterpriseSetupMode: "auto",
    enterpriseTranscriptionSetupMode: "auto",
  };
  const panel = await mountSettingsPanel(t, {
    module: "/components/settings/unifiedDictation/OnePassStatus.tsx",
    props: { onFix: (target) => fixes.push(target) },
    secrets: clean,
    policy: unmanaged,
  });
  const { useEnterpriseIdentityStore } = await panel.vite.ssrLoadModule(
    "/stores/enterpriseIdentityStore.ts"
  );
  const textOf = () =>
    panel.find((n) => typeof n.props?.children === "string").map((n) => n.props.children);
  const warningIcon = () =>
    panel.find((n) => n.props?.["aria-hidden"] && /text-amber-solid/.test(n.props.className ?? ""));
  const fixBtn = () => panel.find((n) => n.props?.children === `${copy}.status.fix`)[0];
  const reset = async () => {
    await panel.setStore(clean);
    await panel.setPolicy(unmanaged);
    await React.act(async () =>
      useEnterpriseIdentityStore.setState({
        status: "idle",
        config: null,
        accountId: null,
        workspaceId: null,
        authGeneration: null,
      })
    );
  };
  const expectReason = async (reason, expectedFix) => {
    assert.ok(textOf().includes(`${copy}.status.inactive.${reason}`), reason);
    assert.equal(warningIcon().length, 1, `${reason} shows warning icon`);
    if (expectedFix) {
      fixes.length = 0;
      await React.act(async () => fixBtn().props.onClick());
      assert.deepEqual(fixes, [expectedFix], `${reason} Fix target`);
    } else {
      assert.equal(fixBtn(), undefined, `${reason} has no Fix button`);
    }
  };

  assert.ok(textOf().includes(`${copy}.status.active`));

  const cases = [
    ["localStt", { kind: "speechToText" }, () => panel.setStore({ useLocalWhisper: true })],
    [
      "openwhisprStt",
      { kind: "speechToText" },
      () => panel.setStore({ cloudTranscriptionMode: "openwhispr" }),
    ],
    [
      "streamingStt",
      { kind: "speechToText" },
      () =>
        panel.setStore({
          cloudTranscriptionProvider: "deepgram",
          cloudTranscriptionModel: "nova-3",
          deepgramApiKey: "dg-key",
        }),
    ],
    [
      "managedTranscription",
      { kind: "speechToText" },
      () =>
        React.act(async () =>
          useEnterpriseIdentityStore.setState({
            status: "ready",
            accountId: "account-a",
            workspaceId: "workspace-a",
            authGeneration: 1,
            config: {
              generation: 1,
              providers: [
                {
                  provider: "openai-compatible",
                  mode: "managed_required",
                  allowManualSetup: false,
                  version: 1,
                  config: { batch: { defaultDeployment: "company-batch" } },
                },
              ],
            },
          })
        ),
    ],
    [
      "managedCleanup",
      { kind: "cleanup" },
      () =>
        React.act(async () =>
          useEnterpriseIdentityStore.setState({
            status: "ready",
            accountId: "account-a",
            workspaceId: "workspace-a",
            authGeneration: 1,
            config: {
              generation: 1,
              providers: [
                {
                  provider: "bedrock",
                  mode: "managed_required",
                  allowManualSetup: false,
                  version: 1,
                  config: { scopeDefaults: { dictationCleanup: "managed-model" } },
                },
              ],
            },
          })
        ),
    ],
    [
      "policyLlm",
      { kind: "cleanup" },
      () =>
        panel.setPolicy({
          status: "managed",
          appVersion: "1.12.5",
          policy: managedPolicy({
            transcription: { allowedModes: ["providers"] },
            llm: { allowedModes: ["providers"], allowedByokProviders: ["openai"] },
          }),
        }),
    ],
    [
      "policyTranscription",
      { kind: "speechToText" },
      () =>
        panel.setPolicy({
          status: "managed",
          appVersion: "1.12.5",
          policy: managedPolicy({
            transcription: { allowedModes: ["local"] },
            llm: { allowedModes: ["providers"], allowedByokProviders: ["custom"] },
          }),
        }),
    ],
    ["cleanupNotCustom", { kind: "cleanup" }, () => panel.setStore({ cleanupProvider: "openai" })],
    ["noEndpoint", { kind: "cleanup" }, () => panel.setStore({ cleanupCloudBaseUrl: "   " })],
    ["policyLoading", null, () => panel.setPolicy({ status: "loading" })],
    ["noModel", null, () => panel.setStore({ onePassModel: "  " })],
  ];

  for (const [reason, expectedFix, setup] of cases) {
    await reset();
    await setup();
    await expectReason(reason, expectedFix);
  }
});
