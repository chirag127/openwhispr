import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { usePolicySnapshot } from "../../hooks/usePolicy";
import { isScreenContextAllowed } from "../../stores/policyRules";
import {
  selectPolicyEffectiveSettings,
  useSettingsStore,
  type ForkNumberKey,
  type SettingsState,
} from "../../stores/settingsStore";
import type { CleanupContextLimit, CleanupContextSource } from "../../types/electron";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import { ForkNumberInput } from "./CleanupEnhanceSettings";

type SourceKey = keyof SettingsState & `cleanupContext${string}`;

const SOURCES: ReadonlyArray<{
  id: CleanupContextSource;
  key: SourceKey;
  setter: keyof SettingsState;
}> = [
  { id: "screenshot", key: "cleanupContextScreenshot", setter: "setCleanupContextScreenshot" },
  { id: "cursorText", key: "cleanupContextCursorText", setter: "setCleanupContextCursorText" },
  { id: "appInfo", key: "cleanupContextAppInfo", setter: "setCleanupContextAppInfo" },
  {
    id: "recentDictations",
    key: "cleanupContextRecentDictations",
    setter: "setCleanupContextRecentDictations",
  },
  {
    id: "claudeSession",
    key: "cleanupContextClaudeSession",
    setter: "setCleanupContextClaudeSession",
  },
  { id: "terminal", key: "cleanupContextTerminal", setter: "setCleanupContextTerminal" },
  { id: "history", key: "cleanupContextHistory", setter: "setCleanupContextHistory" },
  { id: "git", key: "cleanupContextGit", setter: "setCleanupContextGit" },
];

const LIMITS: ReadonlyArray<{
  id: CleanupContextLimit;
  key: ForkNumberKey;
  setter: keyof SettingsState;
}> = [
  {
    id: "claudeMessages",
    key: "cleanupContextClaudeMessages",
    setter: "setCleanupContextClaudeMessages",
  },
  {
    id: "terminalLines",
    key: "cleanupContextTerminalLines",
    setter: "setCleanupContextTerminalLines",
  },
  {
    id: "historyCount",
    key: "cleanupContextHistoryCount",
    setter: "setCleanupContextHistoryCount",
  },
  { id: "recentCount", key: "cleanupContextRecentCount", setter: "setCleanupContextRecentCount" },
  {
    id: "recentMinutes",
    key: "cleanupContextRecentMinutes",
    setter: "setCleanupContextRecentMinutes",
  },
  {
    id: "surroundingChars",
    key: "cleanupContextSurroundingChars",
    setter: "setCleanupContextSurroundingChars",
  },
  { id: "gitCommits", key: "cleanupContextGitCommits", setter: "setCleanupContextGitCommits" },
];

/** Fork-only: which context "Also enhance" sends, and how much of each. */
export default function CleanupContextSourcesSettings() {
  const { t } = useTranslation();
  const policy = usePolicySnapshot();
  const screenAllowed = isScreenContextAllowed(policy);
  const values = useSettingsStore(
    useShallow((state) => {
      const effective = selectPolicyEffectiveSettings(state, policy);
      const picked: Record<string, boolean | number> = {};
      for (const { key } of SOURCES) picked[key] = effective[key] as boolean;
      for (const { key } of LIMITS) picked[key] = effective[key];
      return picked;
    })
  );
  // A renderer hot-reloaded into a main process that predates the feature.
  const available = typeof window.electronAPI?.captureCleanupContext === "function";
  const call = (setter: keyof SettingsState, value: boolean | number) =>
    (useSettingsStore.getState()[setter] as (value: boolean | number) => void)(value);
  const copy = "settingsPage.cleanupContext";

  return (
    <div>
      <div className="mb-3">
        <h3 className="text-xs font-semibold text-foreground tracking-tight">
          {t(`${copy}.title`)}
        </h3>
        <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">
          {t(`${copy}.description`)}
        </p>
        <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
          {t(`${copy}.privacyNote`)}
        </p>
        {!available && (
          <p className="text-xs text-warning mt-1 leading-relaxed">
            {t(`${copy}.unavailableUntilRestart`)}
          </p>
        )}
      </div>
      <SettingsPanel className="mb-4">
        {SOURCES.map(({ id, key, setter }) => {
          const blocked = id === "screenshot" && !screenAllowed;
          return (
            <SettingsPanelRow key={id}>
              <SettingsRow
                label={t(`${copy}.sources.${id}.label`)}
                description={
                  blocked ? t(`${copy}.policyBlocked`) : t(`${copy}.sources.${id}.description`)
                }
              >
                <Toggle
                  ariaLabel={t(`${copy}.sources.${id}.label`)}
                  checked={values[key] === true}
                  disabled={blocked}
                  onChange={(value) => call(setter, value)}
                />
              </SettingsRow>
            </SettingsPanelRow>
          );
        })}
      </SettingsPanel>
      <SettingsPanel>
        {LIMITS.map(({ id, key, setter }) => (
          <SettingsPanelRow key={id}>
            <SettingsRow label={t(`${copy}.limits.${id}`)}>
              <ForkNumberInput
                settingKey={key}
                value={values[key] as number}
                ariaLabel={t(`${copy}.limits.${id}`)}
                onCommit={(value) => call(setter, value)}
              />
            </SettingsRow>
          </SettingsPanelRow>
        ))}
      </SettingsPanel>
    </div>
  );
}
