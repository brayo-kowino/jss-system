// ==========================================================================
// Eeskia Theme Management (Light / Dark / System)
// ==========================================================================

import { applyThemeVariables, updateThemeColor } from "./theme-engine.js";

const STORAGE_KEY = "eeskia_theme";
const SYSTEM_APPEARANCE = "(prefers-color-scheme: dark)";

function applyEffectiveTheme(effective) {
  document.documentElement.dataset.theme = effective;
  if (document.documentElement.dataset.portal === "admin") return;
  try {
    const raw = localStorage.getItem("eeskia_branding_cache");
    const { primary, secondary } = JSON.parse(raw) || {};
    if (primary && secondary) {
      applyThemeVariables(primary, secondary, effective);
      return;
    }
  } catch { /* Branding is optional. */ }
  updateThemeColor(effective === "dark" ? "#0B0F19" : "#14538A");
}

function resolveTheme(mode) {
  if (mode === "dark" || mode === "light") return mode;
  return globalThis.window?.matchMedia?.(SYSTEM_APPEARANCE)?.matches ? "dark" : "light";
}

/**
 * Returns saved theme mode: 'light', 'dark', or 'system'.
 * @returns {'light' | 'dark' | 'system'}
 */
export function getTheme() {
  try {
    const mode = localStorage.getItem(STORAGE_KEY);
    return mode === "light" || mode === "dark" ? mode : "system";
  } catch {
    return "system";
  }
}

/**
 * Returns effective active theme: 'light' or 'dark'.
 * @returns {'light' | 'dark'}
 */
export function getEffectiveTheme() {
  return resolveTheme(getTheme());
}

/**
 * Sets the theme and updates the document and persistence.
 * @param {'light' | 'dark' | 'system'} mode
 */
export function setTheme(mode) {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // best-effort persistence
  }

  const effective = resolveTheme(mode);
  if (typeof document !== "undefined") applyEffectiveTheme(effective);

  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("themechange", { detail: { theme: mode, effectiveTheme: effective } }));
  }
}

/**
 * Toggles between light and dark modes.
 * @returns {'light' | 'dark'} the new effective theme
 */
export function toggleTheme() {
  const current = getEffectiveTheme();
  const next = current === "dark" ? "light" : "dark";
  setTheme(next);
  return next;
}

/**
 * Initializes theme listeners and ensures documentElement has the active theme.
 */
export function initTheme() {
  if (typeof window === "undefined") return;

  applyEffectiveTheme(getEffectiveTheme());

  // Watch for system appearance changes when in system mode
  if (window.matchMedia) {
    const mql = window.matchMedia(SYSTEM_APPEARANCE);
    const handler = (e) => {
      if (getTheme() === "system") {
        const nextEffective = e.matches ? "dark" : "light";
        applyEffectiveTheme(nextEffective);
        window.dispatchEvent(new CustomEvent("themechange", { detail: { theme: "system", effectiveTheme: nextEffective } }));
      }
    };
    if (mql.addEventListener) {
      mql.addEventListener("change", handler);
    } else if (mql.addListener) {
      mql.addListener(handler);
    }
  }
}
