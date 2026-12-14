import React from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors, type ThemeMode } from '../theme';

const MODES: Array<{ value: ThemeMode; label: string; emoji: string }> = [
  { value: 'light', label: 'Light', emoji: '☀️' },
  { value: 'dark', label: 'Dark', emoji: '🌙' },
  { value: 'system', label: 'System', emoji: '⚙️' },
];

/** 3-option segmented appearance card for Profile screens. */
export function ThemeToggleCard() {
  const { mode, setMode } = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>🎨 Appearance</Text>
      <Text style={styles.sub}>Choose Light, Dark, or match your device setting</Text>
      <View style={styles.row}>
        {MODES.map((m) => {
          const active = mode === m.value;
          return (
            <TouchableOpacity
              key={m.value}
              style={[styles.chip, active && styles.chipActive]}
              onPress={() => { void setMode(m.value); }}
              accessibilityRole="radio"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${m.label} theme`}
            >
              <Text style={[styles.chipText, active && styles.chipTextActive]}>
                {m.emoji} {m.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

/** Compact 1-tap Light/Dark pill for headers (Login / Home). */
export function ThemeTogglePill({ onDarkSurface = false }: { onDarkSurface?: boolean }) {
  const { isDark, toggleMode } = useTheme();
  const styles = useThemedStyles(createStyles);

  return (
    <TouchableOpacity
      style={[styles.pill, onDarkSurface && styles.pillOnDark]}
      onPress={toggleMode}
      accessibilityRole="button"
      accessibilityLabel={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      <Text style={[styles.pillText, onDarkSurface && styles.pillTextOnDark]}>
        {isDark ? '☀️ Light' : '🌙 Dark'}
      </Text>
    </TouchableOpacity>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  card: {
    backgroundColor: Colors.card,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: Spacing.md,
    marginBottom: Spacing.md,
    ...Shadow.sm,
  },
  title: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2, marginBottom: Spacing.sm },
  row: { flexDirection: 'row', gap: Spacing.xs },
  chip: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: Colors.border,
    borderRadius: Radius.full,
    paddingVertical: 9,
    alignItems: 'center',
    backgroundColor: Colors.subtle,
  },
  chipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  chipText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted },
  chipTextActive: { color: Colors.white },
  pill: {
    backgroundColor: Colors.card,
    borderWidth: 1,
    borderColor: Colors.border,
    borderRadius: Radius.full,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  pillOnDark: {
    backgroundColor: 'rgba(255,255,255,0.18)',
    borderColor: 'rgba(255,255,255,0.45)',
  },
  pillText: { fontSize: 13, fontWeight: '700', color: Colors.textMain },
  pillTextOnDark: { color: Colors.white },
});
