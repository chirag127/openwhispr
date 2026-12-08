import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settingsStore";
import type { GitHubSyncStatus } from "../../types/electron";
import { Loader2, RefreshCw } from "../icons";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import { ForkNumberInput } from "./CleanupEnhanceSettings";

const copy = "settingsPage.githubSync";

function formatTime(at: number): string {
  try {
    return new Date(at).toLocaleString();
  } catch {
    return String(at);
  }
}

/**
 * Fork-only: back up history text, the dictionary, snippets, notes and
 * non-secret settings to a private GitHub repository through the system git.
 */
export default function GitHubDataSyncSettings() {
  const { t } = useTranslation();
  const repoId = useId();
  const s = useSettingsStore(
    useShallow((state) => ({
      enabled: state.githubSyncEnabled,
      repoUrl: state.githubSyncRepoUrl,
      interval: state.githubSyncIntervalMinutes,
      includeNotes: state.githubSyncIncludeNotes,
    }))
  );
  const store = useSettingsStore.getState;
  const api = window.electronAPI;
  // A renderer hot-reloaded into a main process that predates the feature.
  const available = typeof api?.githubSyncNow === "function";
  const [status, setStatus] = useState<GitHubSyncStatus | null>(null);
  const [manualRunning, setManualRunning] = useState(false);
  const [repoDraft, setRepoDraft] = useState(s.repoUrl);
  useEffect(() => setRepoDraft(s.repoUrl), [s.repoUrl]);

  useEffect(() => {
    if (!available) return undefined;
    let active = true;
    void api
      ?.githubSyncGetStatus?.()
      .then((next) => {
        if (active && next) setStatus(next);
      })
      .catch(() => {});
    const dispose = api?.onGithubSyncStatus?.((next) => {
      if (active && next) setStatus(next);
    });
    return () => {
      active = false;
      dispose?.();
    };
  }, [api, available]);

  const syncNow = async () => {
    if (!api?.githubSyncNow) return;
    setManualRunning(true);
    try {
      const next = await api.githubSyncNow();
      if (next) setStatus(next);
    } catch {
      // The status broadcast carries the error code; nothing else to show here.
    } finally {
      setManualRunning(false);
    }
  };

  const running = manualRunning || status?.running === true;
  const last = status?.lastResult ?? null;
  const lastLine = !last
    ? t(`${copy}.never`)
    : last.ok
      ? [
          `${t(`${copy}.success`)} · ${formatTime(last.at)}`,
          typeof last.imported === "number" ? t(`${copy}.imported`, { total: last.imported }) : "",
          typeof last.exported === "number" ? t(`${copy}.exported`, { total: last.exported }) : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : `${t(`${copy}.errors.${last.code ?? "GIT_FAILED"}`)} · ${formatTime(last.at)}`;

  return (
    <div>
      <div className="mb-3">
        <h3 className="text-xs font-semibold text-foreground tracking-tight">
          {t(`${copy}.title`)}
        </h3>
        <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">
          {t(`${copy}.description`)}
        </p>
        {!available && (
          <p className="text-xs text-warning mt-1 leading-relaxed">
            {t(`${copy}.unavailableUntilRestart`)}
          </p>
        )}
      </div>
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.enable`)}>
            <Toggle
              ariaLabel={t(`${copy}.enable`)}
              checked={s.enabled}
              onChange={(value) => store().setGithubSyncEnabled(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <div className="space-y-1.5">
            <label htmlFor={repoId} className="text-xs font-medium text-foreground">
              {t(`${copy}.repoUrl`)}
            </label>
            <Input
              id={repoId}
              dir="ltr"
              type="url"
              className="h-8 text-xs"
              value={repoDraft}
              onChange={(event) => setRepoDraft(event.target.value)}
              onBlur={() => {
                const next = repoDraft.trim();
                if (next !== s.repoUrl) store().setGithubSyncRepoUrl(next);
              }}
            />
            <p className="text-xs text-muted-foreground/80 leading-relaxed">
              {t(`${copy}.repoUrlHelp`)}
            </p>
          </div>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.interval`)} description={t(`${copy}.intervalHelp`)}>
            <ForkNumberInput
              settingKey="githubSyncIntervalMinutes"
              value={s.interval}
              ariaLabel={t(`${copy}.interval`)}
              onCommit={(value) => store().setGithubSyncIntervalMinutes(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.includeNotes`)}>
            <Toggle
              ariaLabel={t(`${copy}.includeNotes`)}
              checked={s.includeNotes}
              onChange={(value) => store().setGithubSyncIncludeNotes(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t(`${copy}.lastResult`)}
            description={
              <span role="status" aria-live="polite">
                {lastLine}
                {status?.nextRunAt ? (
                  <>
                    <br />
                    {t(`${copy}.nextRun`, { time: formatTime(status.nextRunAt) })}
                  </>
                ) : null}
              </span>
            }
          >
            <Button
              variant="outline"
              size="sm"
              onClick={() => void syncNow()}
              disabled={!available || running || !s.enabled}
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              {running ? t(`${copy}.syncing`) : t(`${copy}.syncNow`)}
            </Button>
          </SettingsRow>
        </SettingsPanelRow>
      </SettingsPanel>
    </div>
  );
}
