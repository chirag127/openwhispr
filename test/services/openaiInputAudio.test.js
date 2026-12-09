const test = require("node:test");
const assert = require("node:assert/strict");

const load = () => import("../../src/services/ai/inferenceProviders/openai.ts");

// Fork "Unified dictation": one chat request carries the recording as an
// input_audio part (and the active window's screenshot), sent once.

const providerContext = {
  getApiKey: async () => "test-key",
  getSystemPrompt: () => "Clean the transcript",
  getCustomDictionary: () => [],
  getPreferredLanguage: () => "en",
  getUiLanguage: () => "en",
  callChatCompletionsApi: async () => {
    throw new Error("Unexpected chat completions delegation");
  },
  calculateMaxTokens: () => 4096,
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function stubFetch(t, reply) {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || "GET";
    requests.push({ url, method, body: init.body ? JSON.parse(init.body) : null });
    return reply(url, method, requests.length);
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return requests;
}

const chatReply = {
  choices: [{ message: { content: '{"transcript":"a","cleaned":"A."}' }, finish_reason: "stop" }],
  usage: { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940 },
};

async function callWithAudio(base, config = {}) {
  const { openaiProvider } = await load();
  return openaiProvider.call({
    text: "The attached audio is the dictation.",
    model: "dictation",
    agentName: null,
    config: {
      provider: "custom",
      baseUrl: base,
      customApiKey: "k",
      systemPrompt: "One-pass system prompt",
      audioInput: { data: "QUJD", format: "webm" },
      ...config,
    },
    ctx: providerContext,
  });
}

test("audio goes only to /chat/completions as text, input_audio, then image_url", async (t) => {
  const base = "https://audio-chat.example/v1";
  // Without the audio gate a custom base is probed (GET /models) and tried on /responses first.
  const requests = stubFetch(t, () => json(chatReply));

  const reply = await callWithAudio(base, {
    screenContext: { mediaType: "image/jpeg", data: "SU1H" },
    maxTokens: 12345,
  });

  assert.equal(reply, '{"transcript":"a","cleaned":"A."}');
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.url}`),
    [`POST ${base}/chat/completions`]
  );
  const [system, user] = requests[0].body.messages;
  assert.deepEqual(system, { role: "system", content: "One-pass system prompt" });
  assert.deepEqual(user.content, [
    { type: "text", text: "The attached audio is the dictation." },
    { type: "input_audio", input_audio: { data: "QUJD", format: "webm" } },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,SU1H" } },
  ]);
  const cap = requests[0].body.max_tokens ?? requests[0].body.max_completion_tokens;
  assert.equal(cap, 12345);
});

test("audio without a screenshot sends text and input_audio only", async (t) => {
  const requests = stubFetch(t, () => json(chatReply));
  await callWithAudio("https://audio-noimage.example/v1");
  assert.deepEqual(
    requests[0].body.messages[1].content.map((part) => part.type),
    ["text", "input_audio"]
  );
});

test("maxRetries 0 makes a single attempt on a 503", async (t) => {
  const requests = stubFetch(t, () => json({ error: { message: "busy" } }, 503));
  await assert.rejects(callWithAudio("https://audio-503.example/v1", { maxRetries: 0 }));
  assert.equal(requests.length, 1);
});

test("audio goes to one endpoint only: a gateway path's 404 is not re-sent elsewhere", async (t) => {
  const base = "https://audio-probe.example/gateway";
  const requests = stubFetch(t, () => json({ error: { message: "not found" } }, 404));
  await assert.rejects(callWithAudio(base, { maxRetries: 0 }));
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.url}`),
    [`POST ${base}/v1/chat/completions`]
  );
});

test("a length-capped audio reply throws when complete output is required", async (t) => {
  stubFetch(t, () =>
    json({ choices: [{ message: { content: '{"transcript":"a' }, finish_reason: "length" }] })
  );
  await assert.rejects(
    callWithAudio("https://audio-length.example/v1", { requireCompleteOutput: true }),
    /truncated/
  );
});

test("the request's token usage is kept for its send record, once", async (t) => {
  stubFetch(t, () => json(chatReply));
  const { takeReportedUsage } = await load();
  await callWithAudio("https://audio-usage.example/v1", { requestId: "req-usage-1" });
  assert.deepEqual(takeReportedUsage("req-usage-1"), {
    promptTokens: 900,
    completionTokens: 40,
    totalTokens: 940,
  });
  assert.equal(takeReportedUsage("req-usage-1"), null);
});
