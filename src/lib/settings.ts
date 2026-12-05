import { invoke } from "@tauri-apps/api/core";
import type { Preferences as AchievementPreferences } from "./achievements";
import type { AudioConfig, AudioSettings } from "./audio";
import type { ProviderSettings } from "./soundtrack";

export interface PreferenceDefaults {
  audio: AudioSettings;
  achievements: AchievementPreferences;
  archive: ProviderSettings;
}

export const settingsPreferences = {
  defaults: () => invoke<PreferenceDefaults>("preference_defaults"),
  reset: (scope: "all" | "music" | "achievements") => invoke<AudioConfig | null>("reset_preferences", { scope }),
};
