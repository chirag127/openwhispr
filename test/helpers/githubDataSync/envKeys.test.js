const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const Module = require("node:module");

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "electron") {
    return {
      app: { getPath: () => os.tmpdir(), getAppPath: () => process.cwd(), isReady: () => false },
      safeStorage: { isEncryptionAvailable: () => false },
      BrowserWindow: { getAllWindows: () => [] },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

const EnvironmentManager = require("../../../src/helpers/environment.js");
const { SECRET_STORE_KEYS_BY_ENV } = require("../../../src/config/secretKeys.js");

test("environment.js still exports the class and adds NON_SECRET_ENV_KEYS", () => {
  assert.equal(typeof EnvironmentManager, "function");
  assert.ok(Array.isArray(EnvironmentManager.NON_SECRET_ENV_KEYS));
  assert.ok(EnvironmentManager.NON_SECRET_ENV_KEYS.includes("UI_LANGUAGE"));
});

test("NON_SECRET_ENV_KEYS holds no secret, hotkey or device-specific key", () => {
  const secrets = new Set(Object.keys(SECRET_STORE_KEYS_BY_ENV));
  for (const key of EnvironmentManager.NON_SECRET_ENV_KEYS) {
    assert.equal(secrets.has(key), false, key);
    assert.equal(/KEY$|TOKEN|SECRET|PASSWORD|HEADERS|PROFILE/.test(key), false, key);
    assert.equal(/GPU|CUDA|VULKAN|THREADS|LOG_LEVEL/.test(key), false, key);
  }
});
