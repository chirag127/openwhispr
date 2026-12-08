// Fork-only "Also enhance": processText cuts the corrected-terms trailer off
// before validation and paste, reports the terms, and sends providers a config
// that survives structured clone (IPC).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRendererServer, installBrowserGlobals } = require("../lib/rendererTestHarness");

const RAW = "ask prianka to run cube control";
const CLEAN = "Ask Priyanka to run kubectl.";

test("an enhanced cleanup reply loses its trailer and reports its terms", async (t) => {
  const { window } = installBrowserGlobals(t);
  const vite = await createRendererServer(t, { cachePrefix: "openwhispr-enhance-trailer-" });
  const service = (await vite.ssrLoadModule("/services/ReasoningService.ts")).default;
  t.after(() => service.destroy());
  const { useSettingsStore } = await vite.ssrLoadModule("/stores/settingsStore.ts");
  const { usePolicyStore } = await vite.ssrLoadModule("/stores/policyStore.ts");
  usePolicyStore.setState({ status: "unmanaged", policy: null });
  useSettingsStore.setState({ customPrompts: { cleanup: "" } });

  let reply = "";
  const ipcCalls = [];
  window.electronAPI.processLocalReasoning = async (userContent, _model, _agent, config) => {
    ipcCalls.push({ userContent, config });
    return { success: true, text: reply };
  };
  const run = (config, onTerms) =>
    service.processText(
      RAW,
      "test-model",
      null,
      { provider: "local", inferenceScope: "dictationCleanup", ...config },
      undefined,
      onTerms
    );

  await t.test("the trailer is stripped and the terms reported", async () => {
    reply = `${CLEAN}\n<corrected_terms>["Priyanka","kubectl"]</corrected_terms>`;
    const seen = [];
    const result = await run(
      { enhance: true, enhanceContext: { selectedText: "Priyanka" } },
      (terms) => seen.push(terms)
    );
    assert.equal(result, CLEAN);
    assert.deepEqual(seen, [["Priyanka", "kubectl"]]);
    const { userContent, config } = ipcCalls.at(-1);
    assert.match(userContent, /<context>/);
    assert.match(config.systemPrompt, /ENHANCE:/);
    // Every field must cross IPC: structuredClone throws on a function.
    assert.doesNotThrow(() => structuredClone(config));
  });

  await t.test("the trailer is stripped before the duplicate check", async () => {
    // Without the strip, the trailer's words break the exact-halves match and a
    // duplicated reply would pass; with it, validation sees the duplicate.
    const twice = "one two three four five six seven";
    reply = `${twice}\n${twice}\n<corrected_terms>[]</corrected_terms>`;
    await assert.rejects(run({ enhance: true }), { code: "CLEANUP_OUTPUT_INVALID" });
  });

  await t.test("a custom prompt skips validation but still loses the trailer", async () => {
    useSettingsStore.setState({ customPrompts: { cleanup: "My prompt" } });
    t.after(() => useSettingsStore.setState({ customPrompts: { cleanup: "" } }));
    reply = `${CLEAN}\n<corrected_terms>["kubectl"]</corrected_terms>`;
    assert.equal(await run({ enhance: true }), CLEAN);
  });

  await t.test("without enhance the reply is untouched and no terms are reported", async () => {
    useSettingsStore.setState({ customPrompts: { cleanup: "" } });
    reply = `${CLEAN}\n<corrected_terms>["kubectl"]</corrected_terms>`;
    let called = false;
    const result = await run({}, () => (called = true));
    assert.equal(result, reply);
    assert.equal(called, false);
    assert.doesNotMatch(ipcCalls.at(-1).userContent, /<context>/);
  });
});
