import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  StyleSheet,
  type ImageStyle,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

export type ThemeId =
  | 'amoled'
  | 'midnight'
  | 'violet'
  | 'crimson'
  | 'forest'
  | 'graphite';

export interface ThemeColors {
  primary: string;
  primaryText: string;
  primarySoft: string;
  background: string;
  surface: string;
  surfaceRaised: string;
  border: string;
  text: string;
  textMuted: string;
  textOnPrimary: string;
  ownBubble: string;
  peerBubble: string;
  link: string;
  danger: string;
  dangerSoft: string;
  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  overlay: string;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  description: string;
  colors: ThemeColors;
}

export const THEMES: ThemeDefinition[] = [
  {
    id: 'amoled',
    name: 'AMOLED Dark',
    description: 'Pure black with emerald accent',
    colors: {
      primary: '#0E8A5F',
      primaryText: '#6EE7B7',
      primarySoft: '#0B1F18',
      background: '#000000',
      surface: '#0B0B0C',
      surfaceRaised: '#151517',
      border: '#26262A',
      text: '#F4F4F5',
      textMuted: '#A1A1AA',
      textOnPrimary: '#FFFFFF',
      ownBubble: '#0A5C48',
      peerBubble: '#161618',
      link: '#FDE68A',
      danger: '#F87171',
      dangerSoft: '#2A1517',
      success: '#4ADE80',
      successSoft: '#0E2419',
      warning: '#FBBF24',
      warningSoft: '#2A2110',
      overlay: 'rgba(0, 0, 0, 0.97)',
    },
  },
  {
    id: 'midnight',
    name: 'Midnight Blue',
    description: 'Deep navy with sky-blue glow',
    colors: {
      primary: '#2563EB',
      primaryText: '#93C5FD',
      primarySoft: '#0C1B36',
      background: '#050A16',
      surface: '#0C1426',
      surfaceRaised: '#15203A',
      border: '#263450',
      text: '#F1F5F9',
      textMuted: '#94A3B8',
      textOnPrimary: '#FFFFFF',
      ownBubble: '#1D4ED8',
      peerBubble: '#131E34',
      link: '#7DD3FC',
      danger: '#FB7185',
      dangerSoft: '#35161F',
      success: '#4ADE80',
      successSoft: '#10291E',
      warning: '#FBBF24',
      warningSoft: '#2C2210',
      overlay: 'rgba(5, 10, 22, 0.97)',
    },
  },
  {
    id: 'violet',
    name: 'Deep Violet',
    description: 'Plum black with lavender accent',
    colors: {
      primary: '#7C3AED',
      primaryText: '#C4B5FD',
      primarySoft: '#1D1133',
      background: '#090512',
      surface: '#130C22',
      surfaceRaised: '#1F1535',
      border: '#35254F',
      text: '#F5F3FF',
      textMuted: '#A79ABF',
      textOnPrimary: '#FFFFFF',
      ownBubble: '#5B21B6',
      peerBubble: '#1B122B',
      link: '#F0ABFC',
      danger: '#FB7185',
      dangerSoft: '#361420',
      success: '#4ADE80',
      successSoft: '#132719',
      warning: '#FBBF24',
      warningSoft: '#2E2210',
      overlay: 'rgba(9, 5, 18, 0.97)',
    },
  },
  {
    id: 'crimson',
    name: 'Crimson Night',
    description: 'Warm charcoal with ruby accent',
    colors: {
      primary: '#BE123C',
      primaryText: '#FDA4AF',
      primarySoft: '#2C0F18',
      background: '#0D0507',
      surface: '#170B0F',
      surfaceRaised: '#261219',
      border: '#41202A',
      text: '#FFF1F2',
      textMuted: '#BBA1A7',
      textOnPrimary: '#FFFFFF',
      ownBubble: '#9F1239',
      peerBubble: '#201014',
      link: '#FDE68A',
      danger: '#F87171',
      dangerSoft: '#3B1418',
      success: '#4ADE80',
      successSoft: '#142619',
      warning: '#FBBF24',
      warningSoft: '#30220F',
      overlay: 'rgba(13, 5, 7, 0.97)',
    },
  },
  {
    id: 'forest',
    name: 'Forest Shadow',
    description: 'Pine black with lime accent',
    colors: {
      primary: '#15803D',
      primaryText: '#86EFAC',
      primarySoft: '#0C2216',
      background: '#040C08',
      surface: '#0A1710',
      surfaceRaised: '#12271C',
      border: '#223D2D',
      text: '#F0FDF4',
      textMuted: '#9BB8A5',
      textOnPrimary: '#FFFFFF',
      ownBubble: '#166534',
      peerBubble: '#102017',
      link: '#FDE68A',
      danger: '#FB7185',
      dangerSoft: '#30161B',
      success: '#4ADE80',
      successSoft: '#0F2A19',
      warning: '#FBBF24',
      warningSoft: '#29210F',
      overlay: 'rgba(4, 12, 8, 0.97)',
    },
  },
  {
    id: 'graphite',
    name: 'Graphite Slate',
    description: 'Neutral steel with soft silver accent',
    colors: {
      primary: '#475569',
      primaryText: '#CBD5E1',
      primarySoft: '#1A202B',
      background: '#0D1015',
      surface: '#151A22',
      surfaceRaised: '#202732',
      border: '#323B49',
      text: '#F8FAFC',
      textMuted: '#94A3B8',
      textOnPrimary: '#FFFFFF',
      ownBubble: '#334155',
      peerBubble: '#1C222C',
      link: '#FBBF24',
      danger: '#F87171',
      dangerSoft: '#2E181B',
      success: '#4ADE80',
      successSoft: '#15271C',
      warning: '#FBBF24',
      warningSoft: '#2B2312',
      overlay: 'rgba(13, 16, 21, 0.97)',
    },
  },
];

export const DEFAULT_THEME_ID: ThemeId = 'amoled';
const THEME_STORAGE_KEY = 'varta.theme';

let activeThemeId: ThemeId = DEFAULT_THEME_ID;
const themeListeners = new Set<(id: ThemeId) => void>();
const styleRebuilders: Array<() => void> = [];

export function getThemeDefinition(id: ThemeId = activeThemeId): ThemeDefinition {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

export function getActiveThemeId(): ThemeId {
  return activeThemeId;
}

export function subscribeTheme(listener: (id: ThemeId) => void): () => void {
  themeListeners.add(listener);
  return () => themeListeners.delete(listener);
}

/** Live view of the active palette — always reads the current theme. */
export const colors: ThemeColors = new Proxy({} as ThemeColors, {
  get(_target, property) {
    const palette = getThemeDefinition().colors;
    return (palette as unknown as Record<string | symbol, unknown>)[property];
  },
  has(_target, property) {
    return property in getThemeDefinition().colors;
  },
  ownKeys() {
    return Reflect.ownKeys(getThemeDefinition().colors);
  },
  getOwnPropertyDescriptor(_target, property) {
    const palette = getThemeDefinition().colors as unknown as Record<string | symbol, unknown>;
    if (!(property in palette)) return undefined;
    return { configurable: true, enumerable: true, value: palette[property] };
  },
});

/**
 * Like StyleSheet.create, but rebuilds the underlying StyleSheet whenever the
 * theme changes. Consumers holding the returned object automatically see the
 * new styles on their next render (via ThemeProvider).
 */
type StyleMap = Record<string, ViewStyle | TextStyle | ImageStyle>;

export function createThemedStyles<S extends StyleMap>(
  factory: () => S & StyleMap,
): S {
  let sheet = StyleSheet.create(factory()) as Record<string | symbol, unknown>;
  styleRebuilders.push(() => {
    sheet = StyleSheet.create(factory()) as Record<string | symbol, unknown>;
  });

  return new Proxy({} as S, {
    get(_target, property) {
      return sheet[property];
    },
    has(_target, property) {
      return property in sheet;
    },
    ownKeys() {
      return Reflect.ownKeys(sheet);
    },
    getOwnPropertyDescriptor(_target, property) {
      if (!(property in sheet)) return undefined;
      return { configurable: true, enumerable: true, value: sheet[property] };
    },
  });
}

function activateTheme(id: ThemeId): void {
  activeThemeId = getThemeDefinition(id).id;
  for (const rebuild of styleRebuilders) rebuild();
  for (const listener of themeListeners) listener(activeThemeId);
}

export async function loadSavedTheme(): Promise<ThemeId> {
  try {
    const saved = await AsyncStorage.getItem(THEME_STORAGE_KEY);
    const id = THEMES.some((theme) => theme.id === saved) ? (saved as ThemeId) : DEFAULT_THEME_ID;
    activateTheme(id);
  } catch {
    activateTheme(DEFAULT_THEME_ID);
  }
  return activeThemeId;
}

export async function applyTheme(id: ThemeId): Promise<ThemeId> {
  const next = getThemeDefinition(id).id;
  activateTheme(next);
  try {
    await AsyncStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Theme still applies for this session even if persistence fails.
  }
  return next;
}

export const radius = {
  sm: 8,
  md: 12,
  lg: 18,
  pill: 999,
} as const;
