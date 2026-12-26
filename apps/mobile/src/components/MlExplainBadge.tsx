import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Radius, Spacing, useThemedStyles, type ThemeColors } from '../theme';

interface TopFactor {
  factor: string;
  label: string;
  impact: number;
  direction?: 'supports' | 'opposes';
}

interface MlExplainBadgeProps {
  strategy?: string | null;
  confidence?: number | null;
  reasoning?: string | null;
  topFactorsJson?: string | null;
}

export function MlExplainBadge({ strategy, confidence, reasoning, topFactorsJson }: MlExplainBadgeProps) {
  const styles = useThemedStyles(createStyles);

  let factors: TopFactor[] = [];
  if (topFactorsJson) {
    try {
      const parsed = JSON.parse(topFactorsJson);
      if (Array.isArray(parsed)) factors = parsed.slice(0, 3);
    } catch {
      factors = [];
    }
  }

  if (!reasoning && factors.length === 0) return null;

  const strategyLabel =
    strategy === 'DEFER'
      ? 'ML Deferred'
      : strategy === 'GROUP'
        ? 'ML Grouped'
        : 'Priority Send';

  return (
    <View style={styles.box}>
      <View style={styles.topRow}>
        <Text style={styles.badgeLabel}>🧠 {strategyLabel}</Text>
        {typeof confidence === 'number' && (
          <Text style={styles.confText}>{Math.round(confidence * 100)}% conf.</Text>
        )}
      </View>
      {reasoning ? <Text style={styles.reason}>{reasoning}</Text> : null}
      {factors.length > 0 && (
        <View style={styles.chipRow}>
          {factors.map((f, idx) => {
            const pct = Math.round(f.impact * 100);
            const sign = pct >= 0 ? '+' : '';
            return (
              <View key={`${f.factor}-${idx}`} style={styles.chip}>
                <Text style={styles.chipText}>
                  {f.label} ({sign}{pct}%)
                </Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    box: {
      marginTop: Spacing.xs,
      backgroundColor: Colors.subtle,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: Colors.border,
      paddingHorizontal: 10,
      paddingVertical: 8,
      gap: 4,
    },
    topRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    badgeLabel: {
      fontSize: 11,
      fontWeight: '800',
      color: Colors.indigoDark,
    },
    confText: {
      fontSize: 11,
      fontWeight: '700',
      color: Colors.textMuted,
    },
    reason: {
      fontSize: 11,
      color: Colors.textMain,
      lineHeight: 16,
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 5,
      marginTop: 2,
    },
    chip: {
      backgroundColor: Colors.card,
      borderWidth: 1,
      borderColor: Colors.border,
      borderRadius: Radius.full,
      paddingHorizontal: 8,
      paddingVertical: 3,
    },
    chipText: {
      fontSize: 10,
      fontWeight: '600',
      color: Colors.textMuted,
    },
  });
