import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import {
  applyTheme,
  getActiveThemeId,
  loadSavedTheme,
  subscribeTheme,
  THEMES,
  type ThemeDefinition,
  type ThemeId,
} from './theme';

interface ThemeContextValue {
  themeId: ThemeId;
  theme: ThemeDefinition;
  themes: ThemeDefinition[];
  setTheme: (id: ThemeId) => Promise<void>;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [themeId, setThemeId] = useState<ThemeId>(getActiveThemeId);

  useEffect(() => {
    void loadSavedTheme();
    return subscribeTheme(setThemeId);
  }, []);

  const setTheme = useCallback(async (id: ThemeId) => {
    await applyTheme(id);
  }, []);

  const value = useMemo<ThemeContextValue>(() => {
    const definition = THEMES.find((item) => item.id === themeId) ?? THEMES[0];
    return { themeId, theme: definition, themes: THEMES, setTheme };
  }, [themeId, setTheme]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('useTheme must be used inside ThemeProvider');
  return value;
}
