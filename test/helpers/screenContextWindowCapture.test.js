const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const modulePath = require.resolve("../../src/helpers/screenContextCapture");
const originalLoad = Module._load;

// A stand-in for Electron's NativeImage with a BGRA bitmap of one colour.
function fakeImage({
  empty = false,
  width = 800,
  height = 600,
  pixel = [200, 180, 160, 255],
} = {}) {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    toBitmap: () => {
      const buffer = Buffer.alloc(width * height * 4);
      for (let i = 0; i < buffer.length; i += 4) buffer.set(pixel, i);
      return buffer;
    },
    toJPEG: (quality) => ({
      length: 1000,
      toString: () => Buffer.from(`jpeg-${quality}`).toString("base64"),
    }),
    resize: () => fakeImage({ width, height, pixel }),
  };
}

function loadCapture(t, { sources, platform = "win32" }) {
  delete require.cache[modulePath];
  const calls = { getSources: [], warns: [] };
  const originalPlatform = process.platform;
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  t.after(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform, configurable: true });
    delete require.cache[modulePath];
  });
  Module._load = function loadWithMocks(request, parent, isMain) {
    if (request === "electron") {
      return {
        screen: {},
        desktopCapturer: {
          getSources: async (options) => {
            calls.getSources.push(options);
            return sources;
          },
        },
        systemPreferences: { getMediaAccessStatus: () => "granted" },
      };
    }
    if (request.endsWith("debugLogger")) {
      return {
        warn: (message, meta) => calls.warns.push({ message, meta }),
        debug: () => {},
        info: () => {},
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    return { capture: require(modulePath), calls };
  } finally {
    Module._load = originalLoad;
  }
}

test("the target window is found by its handle, hex against decimal", async (t) => {
  const { capture, calls } = loadCapture(t, {
    sources: [
      { id: "window:1:0", name: "Other", thumbnail: fakeImage({ pixel: [1, 2, 3, 255] }) },
      // 0x1A2B is 6699.
      { id: "window:6699:0", name: "Target", thumbnail: fakeImage() },
    ],
  });

  const result = await capture.captureTargetWindow({ hwnd: "00001A2B" });

  assert.equal(result.mediaType, "image/jpeg");
  assert.equal(Buffer.from(result.data, "base64").toString(), "jpeg-82");
  assert.deepEqual(calls.getSources[0].types, ["window"]);
  assert.deepEqual(calls.getSources[0].thumbnailSize, {
    width: capture.MAX_EDGE_PX,
    height: capture.MAX_EDGE_PX,
  });
});

test("no matching window gives null, never the whole display", async (t) => {
  const { capture, calls } = loadCapture(t, {
    sources: [{ id: "window:1:0", name: "Other", thumbnail: fakeImage() }],
  });

  assert.equal(await capture.captureTargetWindow({ hwnd: "0x1A2B" }), null);
  assert.equal(
    calls.getSources.every((options) => !options.types.includes("screen")),
    true
  );
});

test("an empty thumbnail gives null", async (t) => {
  const { capture } = loadCapture(t, {
    sources: [{ id: "window:6699:0", thumbnail: fakeImage({ empty: true }) }],
  });
  assert.equal(await capture.captureTargetWindow({ hwnd: "1A2B" }), null);
});

test("an all-black thumbnail (minimized or protected window) gives null", async (t) => {
  const { capture } = loadCapture(t, {
    sources: [{ id: "window:6699:0", thumbnail: fakeImage({ pixel: [0, 0, 0, 255] }) }],
  });
  assert.equal(await capture.captureTargetWindow({ hwnd: "1A2B" }), null);
});

test("an unreadable handle gives null without enumerating windows", async (t) => {
  const { capture, calls } = loadCapture(t, { sources: [] });
  assert.equal(await capture.captureTargetWindow({ hwnd: "zz" }), null);
  assert.equal(await capture.captureTargetWindow({}), null);
  assert.equal(calls.getSources.length, 0);
});

test("malformed source ids are skipped", async (t) => {
  const { capture } = loadCapture(t, {
    sources: [
      { id: "window:abc:0", thumbnail: fakeImage() },
      { id: "screen:0:0", thumbnail: fakeImage() },
    ],
  });
  assert.equal(await capture.captureTargetWindow({ hwnd: "1A2B" }), null);
});
