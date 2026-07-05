"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

import {
  DEFAULT_THEME,
  DEFAULT_MODE,
  STORAGE_KEY,
  MODE_STORAGE_KEY,
  isThemeId,
  type ThemeId,
  type ColorMode,
} from "@/lib/themes";

interface ThemeContextValue {
  theme: ThemeId;
  mode: ColorMode;
  setTheme: (next: ThemeId) => void;
  setMode: (next: ColorMode) => void;
  toggleMode: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readInitialTheme(): ThemeId {
  if (typeof window === "undefined") return DEFAULT_THEME;
  const fromAttr = document.documentElement.dataset.theme;
  if (isThemeId(fromAttr)) return fromAttr;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isThemeId(stored)) return stored;
  } catch { /* ignore */ }
  return DEFAULT_THEME;
}

function readInitialMode(): ColorMode {
  if (typeof window === "undefined") return DEFAULT_MODE;
  const fromAttr = document.documentElement.dataset.mode;
  if (fromAttr === "light" || fromAttr === "dark") return fromAttr;
  try {
    const stored = localStorage.getItem(MODE_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored as ColorMode;
  } catch { /* ignore */ }
  return DEFAULT_MODE;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(readInitialTheme);
  const [mode, setModeState] = useState<ColorMode>(readInitialMode);

  // Apply mode on mount (boot script handles theme, but not mode yet)
  useEffect(() => {
    document.documentElement.dataset.mode = mode;
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* ignore */ }
  }, []);

  const setMode = useCallback((next: ColorMode) => {
    setModeState(next);
    document.documentElement.dataset.mode = next;
    try { localStorage.setItem(MODE_STORAGE_KEY, next); } catch { /* ignore */ }
  }, []);

  const toggleMode = useCallback(() => {
    setMode(mode === "dark" ? "light" : "dark");
  }, [mode, setMode]);

  // Sync across tabs
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key === STORAGE_KEY && isThemeId(e.newValue) && e.newValue !== theme) {
        setThemeState(e.newValue);
        document.documentElement.dataset.theme = e.newValue;
      }
      if (e.key === MODE_STORAGE_KEY && (e.newValue === "light" || e.newValue === "dark")) {
        setModeState(e.newValue as ColorMode);
        document.documentElement.dataset.mode = e.newValue;
      }
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [theme]);

  return (
    <ThemeContext.Provider value={{ theme, mode, setTheme, setMode, toggleMode }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    return {
      theme: DEFAULT_THEME,
      mode: DEFAULT_MODE,
      setTheme: () => {},
      setMode: () => {},
      toggleMode: () => {},
    };
  }
  return ctx;
}
