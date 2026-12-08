// Fork-only "Unified dictation": one request per dictation carries the audio,
// the active-window screenshot and the prompts. The upstream speech-to-text
// settings arrive as children and always sit at the same tree position, so the
// switch never remounts them. Switched off, only the switch row is added.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useScreenRecordingPermission } from "../../hooks/useScreenRecordingPermission";
import { screenContextProtectionWanted } from "../../helpers/onePassDictation.js";
import { useSettingsStore } from "../../stores/settingsStore";
import { SectionHeader, SettingsPanel, SettingsPanelRow, SettingsRow } from "../ui/SettingsSection";
import { Toggle } from "../ui/toggle";
import InferenceConfigEditor from "./InferenceConfigEditor";
import OnePassInputsPanel from "./unifiedDictation/OnePassInputsPanel";
import OnePassModelPicker from "./unifiedDictation/OnePassModelPicker";
import OnePassStatus from "./unifiedDictation/OnePassStatus";
import { endpointHost } from "./unifiedDictation/onePassPresets";
import SectionedPromptEditor from "./unifiedDictation/SectionedPromptEditor";
import { UnifiedFallbackDisclosure } from "./unifiedDictation/UnifiedFallbackDisclosure";

const copy = "settingsPage.unifiedDictation";

interface Props {
  /** The upstream speech-to-text subtree: the fallback when the switch is on. */
  children: ReactNode;
  onOpenCleanup?: () => void;
}

export default function UnifiedDictationSettings({ children, onOpenCleanup }: Props) {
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
  const [fallbackOpen, setFallbackOpen] = useState(false);

  const setOn = (value: boolean) => {
    store().setOnePassDictation(value);
    // Keeps the dictation overlay out of its own screenshots.
    void window.electronAPI?.setScreenContextEnabled?.(screenContextProtectionWanted(store()));
    if (value && s.screenshot && screen.isMacOS && !screen.granted) void screen.request();
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <SettingsPanel>
          <SettingsRow
            className="px-4 py-3"
            label={t(`${copy}.switch.label`)}
            description={t(`${copy}.switch.description`)}
          >
            <Toggle ariaLabel={t(`${copy}.switch.label`)} checked={s.on} onChange={setOn} />
          </SettingsRow>
          {s.on && (
            <SettingsPanelRow>
              <OnePassStatus
                onFix={(target) => {
                  if (target?.kind === "openFallback") setFallbackOpen(true);
                  else if (target?.kind === "cleanup") onOpenCleanup?.();
                }}
              />
            </SettingsPanelRow>
          )}
        </SettingsPanel>
      </div>

      {s.on && (
        <div className="space-y-3">
          <SectionHeader title={t(`${copy}.model.title`)} />
          <OnePassModelPicker onOpenCleanup={onOpenCleanup} />
        </div>
      )}

      {s.on && (
        <div className="space-y-3">
          <SectionHeader
            title={t(`${copy}.inputs.title`)}
            description={t(`${copy}.inputs.description`)}
          />
          <OnePassInputsPanel host={s.host} />
        </div>
      )}

      {s.on && (
        <div className="space-y-3">
          <SectionHeader
            title={t(`${copy}.prompt.title`)}
            description={t(`${copy}.prompt.description`)}
          />
          <SettingsPanel>
            <SettingsPanelRow>
              <SettingsRow
                label={t(`${copy}.prompt.alsoEnhance.label`)}
                description={t(`${copy}.prompt.alsoEnhance.description`)}
              >
                <Toggle
                  ariaLabel={t(`${copy}.prompt.alsoEnhance.label`)}
                  checked={s.enhance}
                  onChange={(value) => store().setCleanupEnhanceEnabled(value)}
                />
              </SettingsRow>
            </SettingsPanelRow>
            <SettingsPanelRow>
              <SectionedPromptEditor />
            </SettingsPanelRow>
          </SettingsPanel>
        </div>
      )}

      <UnifiedFallbackDisclosure
        active={s.on}
        title={t(`${copy}.fallback.title`)}
        summary={t(`${copy}.fallback.summary`)}
        open={fallbackOpen}
        onOpenChange={setFallbackOpen}
        header={
          <div className="mb-4 space-y-3">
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
            {onOpenCleanup && (
              <p className="text-xs text-muted-foreground">
                {t(`${copy}.fallback.cleanupNote`)}{" "}
                <button
                  type="button"
                  onClick={onOpenCleanup}
                  className="font-medium text-primary underline underline-offset-2"
                >
                  {t(`${copy}.fallback.editCleanup`)}
                </button>
              </p>
            )}
          </div>
        }
        footer={
          <div className="mt-6 space-y-3 border-t border-border/70 pt-6">
            <SectionHeader
              title={t(`${copy}.fallback.cleanupTitle`)}
              description={t(`${copy}.fallback.cleanupDescription`)}
            />
            <InferenceConfigEditor scope="dictationCleanup" />
          </div>
        }
      >
        {children}
      </UnifiedFallbackDisclosure>
    </div>
  );
}
