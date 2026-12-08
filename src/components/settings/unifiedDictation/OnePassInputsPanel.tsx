// Fork-only: what the Unified dictation request carries. Cursor text, Claude
// session, terminal and git reuse the Also-enhance context toggles.
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useScreenRecordingPermission } from "../../../hooks/useScreenRecordingPermission";
import { usePolicySnapshot } from "../../../hooks/usePolicy";
import { isScreenContextAllowed } from "../../../stores/policyRules";
import { screenContextProtectionWanted } from "../../../helpers/onePassDictation.js";
import { useSettingsStore, type SettingsState } from "../../../stores/settingsStore";
import { Monitor } from "../../icons";
import PermissionCard from "../../ui/PermissionCard";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../../ui/SettingsSection";
import { Toggle } from "../../ui/toggle";

const copy = "settingsPage.unifiedDictation.inputs";
const COUNTS = Array.from({ length: 11 }, (_, n) => String(n));

const SHARED: ReadonlyArray<{ id: string; key: keyof SettingsState; setter: keyof SettingsState }> =
  [
    { id: "cursorText", key: "cleanupContextCursorText", setter: "setCleanupContextCursorText" },
    {
      id: "claudeSession",
      key: "cleanupContextClaudeSession",
      setter: "setCleanupContextClaudeSession",
    },
    { id: "terminal", key: "cleanupContextTerminal", setter: "setCleanupContextTerminal" },
    { id: "git", key: "cleanupContextGit", setter: "setCleanupContextGit" },
  ];

export default function OnePassInputsPanel({ host }: { host: string }) {
  const { t } = useTranslation();
  const policy = usePolicySnapshot();
  const screenAllowed = isScreenContextAllowed(policy);
  const screen = useScreenRecordingPermission();
  const s = useSettingsStore(
    useShallow((state) => {
      const picked: Record<string, unknown> = {
        screenshot: state.onePassScreenContext,
        appInfo: state.onePassInputAppInfo,
        recent: state.onePassRecentDictations,
      };
      for (const { id, key } of SHARED) picked[id] = state[key];
      return picked;
    })
  );
  const store = useSettingsStore.getState;
  const screenshotOn = s.screenshot === true && screenAllowed;

  const setScreenshot = (value: boolean) => {
    store().setOnePassScreenContext(value);
    // Keeps the dictation overlay out of its own screenshots.
    void window.electronAPI?.setScreenContextEnabled?.(screenContextProtectionWanted(store()));
    if (value && screen.isMacOS && !screen.granted) void screen.request();
  };
  const row = (id: string, control: React.ReactNode, description?: string) => (
    <SettingsPanelRow key={id}>
      <SettingsRow
        label={t(`${copy}.${id}.label`)}
        description={description ?? t(`${copy}.${id}.description`)}
      >
        {control}
      </SettingsRow>
    </SettingsPanelRow>
  );

  return (
    <div className="space-y-3">
      <SettingsPanel>
        {row(
          "audio",
          <span className="rounded-md border border-border px-2 py-0.5 text-xs font-medium">
            {t(`${copy}.audio.always`)}
          </span>
        )}
        {row(
          "screenshot",
          <Toggle
            ariaLabel={t(`${copy}.screenshot.label`)}
            checked={screenshotOn}
            disabled={!screenAllowed || !screen.supported}
            onChange={setScreenshot}
          />,
          !screenAllowed
            ? t("common.managedByOrg")
            : screen.supported
              ? t(`${copy}.screenshot.description`)
              : t(`${copy}.unsupported`)
        )}
        {row(
          "appInfo",
          <Toggle
            ariaLabel={t(`${copy}.appInfo.label`)}
            checked={s.appInfo === true}
            onChange={(value) => store().setOnePassInputAppInfo(value)}
          />
        )}
        {row(
          "recent",
          <Select
            value={String(s.recent)}
            onValueChange={(value) => store().setOnePassRecentDictations(Number(value))}
          >
            <SelectTrigger
              className="h-8 w-28 text-xs rounded-lg px-2.5"
              aria-label={t(`${copy}.recent.label`)}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COUNTS.map((n) => (
                <SelectItem key={n} value={n} className="text-xs py-1.5 ps-2.5 pe-7 rounded-md">
                  {n === "0" ? t(`${copy}.recent.off`) : n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {SHARED.map(({ id, setter }) =>
          row(
            id,
            <Toggle
              ariaLabel={t(`${copy}.${id}.label`)}
              checked={s[id] === true}
              onChange={(value) => (store()[setter] as (value: boolean) => void)(value)}
            />
          )
        )}
      </SettingsPanel>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {host ? t(`${copy}.sentTo`, { host }) : t(`${copy}.sentNowhere`)}
      </p>
      {screenshotOn && screen.isMacOS && !screen.granted && (
        <PermissionCard
          icon={Monitor}
          title={t("dictationAgent.screenContext.permissionTitle")}
          description={t("dictationAgent.screenContext.permissionDescription")}
          granted={false}
          onRequest={screen.request}
          buttonText={t("onboarding.permissions.grantAccess")}
        />
      )}
      {screenshotOn && screen.isMacOS && screen.needsRelaunch && (
        <p className="text-[11px] text-warning/80 leading-snug">
          {t("dictationAgent.screenContext.relaunchHint")}
        </p>
      )}
    </div>
  );
}
