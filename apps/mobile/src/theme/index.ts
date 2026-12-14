import { useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { create } from 'zustand';
import AsyncStorage from '@react-native-async-storage/async-storage';

// ─── Matte Clinical Light Palette ─────────────────────────────────────────────
export const LightColors = {
  // Primary (Deep Clinical Eucalyptus Teal — calm, matte, high contrast)
  teal: '#1F5E5B',
  tealDark: '#164745',
  tealLight: '#EAF2F1',

  // Secondary Accents (Muted Slate Navy & Clinical Steel Blue)
  indigo: '#334E68',
  indigoDark: '#243B53',
  indigoLight: '#ECF1F6',
  blue: '#2C5282',
  blueDark: '#1E4068',
  blueLight: '#EDF2F7',

  // Emergency / SOS (Matte Clinical Crimson — distinct without neon glare)
  emergency: '#9F2B2B',
  emergencyDark: '#7A1F1F',
  emergencyBg: '#FDF2F2',

  // Status (Understated, WCAG AA compliant, zero neon)
  takenBg: '#EDF5F0',
  takenText: '#276749',
  takenBorder: '#C2DEC9',

  pendingBg: '#FAF4E6',
  pendingText: '#92600E',
  pendingBorder: '#E8D6AE',

  missedBg: '#FBF0F0',
  missedText: '#9B2C2C',
  missedBorder: '#E6C2C2',

  criticalBg: '#FBF0F0',
  criticalText: '#9B2C2C',

  highBg: '#FBF3EC',
  highText: '#9C4221',

  mediumBg: '#FAF5E8',
  mediumText: '#8C5E12',

  lowBg: '#EDF5F0',
  lowText: '#276749',

  // Neutrals (Crisp matte paper canvas + pure white cards + hairline borders)
  background: '#F5F7F9',
  card: '#FFFFFF',
  subtle: '#EEF1F5',
  border: '#DCE3EA',
  borderFocus: '#1F5E5B',

  textMain: '#1A2530',
  textMuted: '#52606D',
  textLight: '#8294A5',

  white: '#FFFFFF',
  black: '#111827',

  // Criticality indicators
  criticalityLow: '#2F7A57',
  criticalityMedium: '#A6721A',
  criticalityHigh: '#B4532A',
  criticalityCritical: '#9F2B2B',
};

// ─── Matte Clinical Dark Palette ──────────────────────────────────────────────
export const DarkColors: typeof LightColors = {
  // Primary (Muted Eucalyptus Teal — calm contrast on dark charcoal, zero neon)
  teal: '#2D7D78',
  tealDark: '#7EC4BF',
  tealLight: '#182C2B',

  // Secondary Accents (Matte Slate & Steel Blue)
  indigo: '#507294',
  indigoDark: '#93B4D4',
  indigoLight: '#1B2734',
  blue: '#4D7AA8',
  blueDark: '#8BB8E8',
  blueLight: '#1A2736',

  // Emergency / SOS (Muted Deep Crimson)
  emergency: '#AE3838',
  emergencyDark: '#872424',
  emergencyBg: '#2A181A',

  // Status (Low-glare dark semantic tones)
  takenBg: '#162920',
  takenText: '#7CC69B',
  takenBorder: '#284C39',

  pendingBg: '#2B2316',
  pendingText: '#DFB668',
  pendingBorder: '#4B3C22',

  missedBg: '#2C191B',
  missedText: '#E28D8D',
  missedBorder: '#522B2F',

  criticalBg: '#2C191B',
  criticalText: '#E28D8D',

  highBg: '#2C1F17',
  highText: '#E09F72',

  mediumBg: '#2B2316',
  mediumText: '#DFB668',

  lowBg: '#162920',
  lowText: '#7CC69B',

  // Neutrals (Matte charcoal-slate surfaces, warm off-white ink)
  background: '#0F141A',
  card: '#171E26',
  subtle: '#1F2833',
  border: '#2B3644',
  borderFocus: '#4D9A95',

  textMain: '#E6EDF3',
  textMuted: '#9BA8B6',
  textLight: '#6F8091',

  white: '#FFFFFF',
  black: '#0A0E13',

  // Criticality indicators
  criticalityLow: '#5AA97F',
  criticalityMedium: '#D4A54D',
  criticalityHigh: '#D48757',
  criticalityCritical: '#D46A6A',
};

export type ThemeColors = typeof LightColors;
export type ThemeMode = 'light' | 'dark' | 'system';

// Mutable live alias kept for backwards compatibility
export const Colors: ThemeColors = { ...LightColors };

const STORAGE_KEY = 'medcare_theme_mode';

interface ThemeState {
  mode: ThemeMode;
  loaded: boolean;
  setMode: (mode: ThemeMode) => Promise<void>;
  loadTheme: () => Promise<void>;
}

export const useThemeStore = create<ThemeState>((set) => ({
  mode: 'system',
  loaded: false,

  setMode: async (mode) => {
    set({ mode, loaded: true });
    try {
      await AsyncStorage.setItem(STORAGE_KEY, mode);
    } catch {
      /* ignore storage errors */
    }
  },

  loadTheme: async () => {
    try {
      const saved = await AsyncStorage.getItem(STORAGE_KEY);
      if (saved === 'light' || saved === 'dark' || saved === 'system') {
        set({ mode: saved, loaded: true });
        return;
      }
    } catch {
      /* ignore */
    }
    set({ loaded: true });
  },
}));

export function useTheme() {
  const systemScheme = useColorScheme();
  const { mode, setMode } = useThemeStore();
  const isDark = mode === 'dark' || (mode === 'system' && systemScheme === 'dark');
  const colors = isDark ? DarkColors : LightColors;
  Object.assign(Colors, colors);

  const toggleMode = () => {
    void setMode(isDark ? 'light' : 'dark');
  };

  return { colors, isDark, mode, setMode, toggleMode };
}

export function useThemedStyles<T>(factory: (colors: ThemeColors) => T): T {
  const { colors } = useTheme();
  return useMemo(() => factory(colors), [colors, factory]);
}

export const Spacing = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 22,
  xl: 30,
  xxl: 44,
};

export const Radius = {
  sm: 6,
  md: 10,
  lg: 14,
  full: 9999,
};

export const FontSize = {
  xs: 11,
  sm: 13,
  md: 15,
  lg: 17,
  xl: 20,
  xxl: 24,
  xxxl: 28,
};

// Subtle matte elevation — avoids heavy glossy drop shadows
export const Shadow = {
  sm: {
    shadowColor: '#0A0E13',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 2,
    elevation: 1,
  },
  md: {
    shadowColor: '#0A0E13',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 4,
    elevation: 2,
  },
  lg: {
    shadowColor: '#0A0E13',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 3,
  },
};
