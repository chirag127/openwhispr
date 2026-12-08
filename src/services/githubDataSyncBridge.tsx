import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../stores/settingsStore";
import { isControlPanelWindow } from "../utils/windowContext";
import { filterSyncableSettings } from "../helpers/githubDataSync/settingsFilter.js";
import type { GitHubSyncAppliedSettings } from "../types/electron";

const SNAPSHOT_DEBOUNCE_MS = 5000;

function readLocalStorage(): Record<string, string> {
  const values: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key) continue;
    const value = localStorage.getItem(key);
    if (typeof value === "string") values[key] = value;
  }
  return filterSyncableSettings(values) as Record<string, string>;
}

// A pulled setting is written to localStorage (other windows get the native
// storage event) and replayed here as a storage event, so the store parses it
// with the same rules its cross-window listener uses.
function applySettings(settings: GitHubSyncAppliedSettings) {
  const safe = filterSyncableSettings(settings) as Record<string, string>;
  for (const [key, newValue] of Object.entries(safe)) {
    const oldValue = localStorage.getItem(key);
    if (oldValue === newValue) continue;
    localStorage.setItem(key, newValue);
    window.dispatchEvent(
      new StorageEvent("storage", { key, newValue, oldValue, storageArea: localStorage })
    );
  }
}

/**
 * Fork-only, renderless: sends the GitHub data sync config and a debounced,
 * filtered settings snapshot to main, and applies settings a pull brought in.
 * Runs in the control panel window only; missing preload methods (a renderer
 * hot-reloaded into an older main) make it a no-op.
 */
export default function GitHubDataSyncBridge() {
  const config = useSettingsStore(
    useShallow((state) => ({
      enabled: state.githubSyncEnabled,
      repoUrl: state.githubSyncRepoUrl,
      intervalMinutes: state.githubSyncIntervalMinutes,
      includeNotes: state.githubSyncIncludeNotes,
    }))
  );
  const active = typeof window !== "undefined" && isControlPanelWindow();

  useEffect(() => {
    if (!active) return;
    window.electronAPI?.githubSyncConfigure?.(config);
  }, [active, config]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!active || typeof api?.githubSyncSettingsSnapshot !== "function") return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        try {
          api.githubSyncSettingsSnapshot?.(readLocalStorage());
        } catch {}
      }, SNAPSHOT_DEBOUNCE_MS);
    };
    schedule();
    const unsubscribe = useSettingsStore.subscribe(schedule);
    window.addEventListener("storage", schedule);
    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
      window.removeEventListener("storage", schedule);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return undefined;
    const dispose = window.electronAPI?.onGithubSyncApplySettings?.((settings) => {
      if (settings && typeof settings === "object") applySettings(settings);
    });
    return () => dispose?.();
  }, [active]);

  return null;
}
