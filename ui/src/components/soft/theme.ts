import { inject, type InjectionKey, type Ref, type ComputedRef } from "vue";
export type ThemePreference = "auto" | "light" | "dark";
export type ThemeSurface = "page" | "video";
export interface SoftThemeContext {
  language: ComputedRef<string>;
  surface: ComputedRef<ThemeSurface>;
  theme: ComputedRef<"light" | "dark">;
  portalTarget: Readonly<Ref<HTMLElement | null>>;
}
export const softThemeKey: InjectionKey<SoftThemeContext> = Symbol("Bl2Theme");
export function useSoftTheme(): SoftThemeContext {
  const context = inject(softThemeKey);
  if (!context) throw new Error("Soft components require BlThemeRoot");
  return context;
}
