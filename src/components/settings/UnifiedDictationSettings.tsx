// Fork-only "Unified dictation" page (Settings > AI Models): one request per
// dictation carries the audio, the active-window screenshot and the prompts.
// Switched off, the page is only its switch row, and the Speech to Text and
// Clean up tabs stay upstream's.
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useScreenRecordingPermission } from "../../hooks/useScreenRecordingPermission";
import { screenContextProtectionWanted } from "../../helpers/onePassDictation.js";
import { useSettingsStore } from "../../stores/settingsStore";
import { SectionHeader, SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import InferenceConfigEditor from "./InferenceConfigEditor";
import OnePassInputsPanel from "./unifiedDictation/OnePassInputsPanel";
import OnePassLastRequest from "./unifiedDictation/OnePassLastRequest";
import OnePassModelPicker from "./unifiedDictation/OnePassModelPicker";
import OnePassStatus from "./unifiedDictation/OnePassStatus";
import OnePassTestAudio from "./unifiedDictation/OnePassTestAudio";
import { endpointHost } from "./unifiedDictation/onePassPresets";
import SectionedPromptEditor from "./unifiedDictation/SectionedPromptEditor";
import { UnifiedFallbackDisclosure } from "./unifiedDictation/UnifiedFallbackDisclosure";

const copy = "settingsPage.unifiedDictation";
const LINK = "font-medium text-primary underline underline-offset-2";

interface Props {
  /** Speech to Text > Dictation, with its fallback fold open. */
  onOpenSpeechToText?: () => void;
  /** Language Model > Dictation Cleanup. */
  onOpenCleanup?: () => void;
}

export default function UnifiedDictationSettings({ onOpenSpeechToText, onOpenCleanup }: Props) {
  const { t } = useTranslation();
  const screen = useScreenRecordingPermission();
  const s = useSettingsStore(
    useShallow((state) => ({
      on: state.onePassDictation,
      enhance: state.cleanupEnhanceEnabled,
      fallback: state.onePassFallbackToStt,
      screenshot: state.onePassScreenContext,
      host:
        state.cleanupMode === "providers" && state.cleanupProvider === "custom"
          ? endpointHost(state.cleanupCloudBaseUrl)
          : "",
    }))
  );
  const store = useSettingsStore.getState;

  const setOn = (value: boolean) => {
    store().setOnePassDictation(value);
    // Keeps the dictation overlay out of its own screenshots.
    void window.electronAPI?.setScreenContextEnabled?.(screenContextProtectionWanted(store()));
    if (value && s.screenshot && screen.isMacOS && !screen.granted) void screen.request();
  };
  const toggleRow = (key: string, checked: boolean, onChange: (value: boolean) => void) => (
    <SettingsPanelRow>
      <SettingsRow label={t(`${copy}.${key}.label`)} description={t(`${copy}.${key}.description`)}>
        <Toggle ariaLabel={t(`${copy}.${key}.label`)} checked={checked} onChange={onChange} />
      </SettingsRow>
    </SettingsPanelRow>
  );

  return (
    <div className="space-y-6">
      <SettingsPanel>
        {toggleRow("switch", s.on, setOn)}
        {s.on && (
          <SettingsPanelRow>
            <OnePassStatus
              onFix={(target) =>
                target?.kind === "speechToText" ? onOpenSpeechToText?.() : onOpenCleanup?.()
              }
            />
          </SettingsPanelRow>
        )}
      </SettingsPanel>

      {s.on && (
        <>
          <div className="space-y-3">
            <SectionHeader title={t(`${copy}.model.title`)} />
            <OnePassModelPicker onOpenCleanup={onOpenCleanup} />
            <SettingsPanel>
              <SettingsPanelRow>
                <OnePassTestAudio />
              </SettingsPanelRow>
            </SettingsPanel>
          </div>

          <div className="space-y-3">
            <SectionHeader
              title={t(`${copy}.inputs.title`)}
              description={t(`${copy}.inputs.description`)}
            />
            <OnePassInputsPanel host={s.host} />
          </div>

          <div className="space-y-3">
            <SectionHeader
              title={t(`${copy}.prompt.title`)}
              description={t(`${copy}.prompt.description`)}
            />
            <SettingsPanel>
              {toggleRow("prompt.alsoEnhance", s.enhance, (value) =>
                store().setCleanupEnhanceEnabled(value)
              )}
              <SettingsPanelRow>
                <SectionedPromptEditor />
              </SettingsPanelRow>
            </SettingsPanel>
          </div>

          <div className="space-y-3">
            <SectionHeader title={t(`${copy}.lastRequest.title`)} />
            <OnePassLastRequest />
          </div>

          <UnifiedFallbackDisclosure
            active
            title={t(`${copy}.fallback.title`)}
            summary={t(`${copy}.fallback.summary`)}
          >
            <div className="space-y-4">
              <SettingsPanel>
                <SettingsPanelRow>
                  <SettingsRow
                    label={t(`${copy}.fallback.auto`)}
                    description={t(`${copy}.fallback.autoDescription`)}
                  >
                    <Toggle
                      ariaLabel={t(`${copy}.fallback.auto`)}
                      checked={s.fallback}
                      onChange={(value) => store().setOnePassFallbackToStt(value)}
                    />
                  </SettingsRow>
                </SettingsPanelRow>
              </SettingsPanel>
              <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{t(`${copy}.fallback.cleanupNote`)}</span>
                {onOpenSpeechToText && (
                  <button type="button" onClick={onOpenSpeechToText} className={LINK}>
                    {t(`${copy}.fallback.editStt`)}
                  </button>
                )}
                {onOpenCleanup && (
                  <button type="button" onClick={onOpenCleanup} className={LINK}>
                    {t(`${copy}.fallback.editCleanup`)}
                  </button>
                )}
              </p>
              <div className="space-y-3">
                <SectionHeader
                  title={t(`${copy}.fallback.cleanupTitle`)}
                  description={t(`${copy}.fallback.cleanupDescription`)}
                />
                <InferenceConfigEditor scope="dictationCleanup" />
              </div>
            </div>
          </UnifiedFallbackDisclosure>
        </>
      )}
    </div>
  );
}
