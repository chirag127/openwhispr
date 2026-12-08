import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import {
  clampForkNumber,
  FORK_NUMBER_LIMITS,
  useSettingsStore,
  type ForkNumberKey,
} from "../../stores/settingsStore";
import { Input } from "../ui/input";
import { SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";

/**
 * A fork number setting. Typing stays free; the value is clamped and saved on
 * blur or Enter, so a half-typed "1" never snaps to the minimum mid-edit.
 */
export function ForkNumberInput({
  settingKey,
  value,
  onCommit,
  ariaLabel,
}: {
  settingKey: ForkNumberKey;
  value: number;
  onCommit: (value: number) => void;
  ariaLabel: string;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const { min, max } = FORK_NUMBER_LIMITS[settingKey];
  const commit = () => {
    const next = clampForkNumber(settingKey, draft.trim() === "" ? value : draft);
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };
  return (
    <Input
      dir="ltr"
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      aria-label={ariaLabel}
      className="h-8 w-28 text-xs"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}

/** Fork-only: the "Also enhance" switch and its cleanup-wide options. */
export default function CleanupEnhanceSettings() {
  const { t } = useTranslation();
  const hotkeyId = useId();
  const s = useSettingsStore(
    useShallow((state) => ({
      enabled: state.cleanupEnhanceEnabled,
      timeout: state.cleanupEnhanceTimeoutSeconds,
      maxTokens: state.cleanupEnhanceMaxTokens,
      autoLearn: state.cleanupAutoLearnTerms,
      swapNotice: state.cleanupPasteSwapNotice,
      swapHotkey: state.pasteSwapHotkey,
      cleanupMode: state.cleanupMode,
      hasCustomPrompt: Boolean(state.customPrompts?.cleanup),
    }))
  );
  const store = useSettingsStore.getState;
  const [hotkeyDraft, setHotkeyDraft] = useState(s.swapHotkey);
  useEffect(() => setHotkeyDraft(s.swapHotkey), [s.swapHotkey]);
  const copy = "settingsPage.cleanupEnhance";

  return (
    <div>
      <div className="mb-3">
        <h3 className="text-xs font-semibold text-foreground tracking-tight">
          {t(`${copy}.title`)}
        </h3>
        <p className="text-xs text-muted-foreground/80 mt-0.5 leading-relaxed">
          {t(`${copy}.description`)}
        </p>
      </div>
      <SettingsPanel>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.enable`)} description={t(`${copy}.enableDescription`)}>
            <Toggle
              ariaLabel={t(`${copy}.enable`)}
              checked={s.enabled}
              onChange={(value) => store().setCleanupEnhanceEnabled(value)}
            />
          </SettingsRow>
          {s.cleanupMode === "openwhispr" && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t(`${copy}.cloudModeUnsupported`)}
            </p>
          )}
          {s.hasCustomPrompt && (
            <p className="mt-2 text-xs text-muted-foreground">{t(`${copy}.customPromptNote`)}</p>
          )}
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.timeout`)} description={t(`${copy}.timeoutDescription`)}>
            <ForkNumberInput
              settingKey="cleanupEnhanceTimeoutSeconds"
              value={s.timeout}
              ariaLabel={t(`${copy}.timeout`)}
              onCommit={(value) => store().setCleanupEnhanceTimeoutSeconds(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow label={t(`${copy}.maxTokens`)}>
            <ForkNumberInput
              settingKey="cleanupEnhanceMaxTokens"
              value={s.maxTokens}
              ariaLabel={t(`${copy}.maxTokens`)}
              onCommit={(value) => store().setCleanupEnhanceMaxTokens(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t(`${copy}.autoLearn`)}
            description={t(`${copy}.autoLearnDescription`)}
          >
            <Toggle
              ariaLabel={t(`${copy}.autoLearn`)}
              checked={s.autoLearn}
              onChange={(value) => store().setCleanupAutoLearnTerms(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        <SettingsPanelRow>
          <SettingsRow
            label={t(`${copy}.pasteSwapNotice`)}
            description={t(`${copy}.pasteSwapNoticeDescription`)}
          >
            <Toggle
              ariaLabel={t(`${copy}.pasteSwapNotice`)}
              checked={s.swapNotice}
              onChange={(value) => store().setCleanupPasteSwapNotice(value)}
            />
          </SettingsRow>
        </SettingsPanelRow>
        {s.swapNotice && (
          <SettingsPanelRow>
            <div className="space-y-1.5">
              <label htmlFor={hotkeyId} className="text-xs font-medium text-foreground">
                {t(`${copy}.pasteSwapHotkey`)}
              </label>
              <Input
                id={hotkeyId}
                dir="ltr"
                className="h-8 max-w-xs text-xs"
                value={hotkeyDraft}
                onChange={(event) => setHotkeyDraft(event.target.value)}
                onBlur={() => {
                  const next = hotkeyDraft.trim();
                  if (next !== s.swapHotkey) store().setPasteSwapHotkey(next);
                }}
              />
              <p className="text-xs text-muted-foreground/80 leading-relaxed">
                {t(`${copy}.pasteSwapHotkeyHelp`)}
              </p>
            </div>
          </SettingsPanelRow>
        )}
      </SettingsPanel>
    </div>
  );
}
