import React from 'react';
import { View, Text, StyleSheet, ActivityIndicator } from 'react-native';
import { useRiskForecast } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

export function ProactiveForecastCard({ patientUsername }: { patientUsername: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data, isLoading } = useRiskForecast(patientUsername);

  if (isLoading) {
    return (
      <View style={styles.card}>
        <ActivityIndicator color={Colors.teal} size="small" />
      </View>
    );
  }
  if (!data) return null;

  const fc = data.adherenceRisk48h;
  const urgentRefills = data.refillForecast.filter((r) => r.urgency !== 'OK');
  const pct = Math.round(fc.riskProbability * 100);

  const badgeStyle =
    fc.riskLevel === 'HIGH'
      ? { bg: Colors.criticalBg, text: Colors.criticalText }
      : fc.riskLevel === 'MODERATE'
        ? { bg: Colors.mediumBg, text: Colors.mediumText }
        : { bg: Colors.takenBg, text: Colors.takenText };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>🔮 48h Adherence & Refill Forecast</Text>
          <Text style={styles.sub}>Proactive non-adherence risk & pill depletion check</Text>
        </View>
        <View style={[styles.riskBadge, { backgroundColor: badgeStyle.bg }]}>
          <Text style={[styles.riskBadgeText, { color: badgeStyle.text }]}>
            {fc.riskLevel} ({pct}%)
          </Text>
        </View>
      </View>

      <Text style={styles.action}>{fc.recommendedAction}</Text>

      {fc.topDrivers.length > 0 && (
        <View style={styles.chipRow}>
          {fc.topDrivers.map((d, idx) => (
            <View key={`${d.factor}-${idx}`} style={styles.driverChip}>
              <Text style={styles.driverText}>• {d.label}</Text>
            </View>
          ))}
        </View>
      )}

      {urgentRefills.length > 0 && (
        <View style={styles.refillBox}>
          <Text style={styles.refillTitle}>💊 Upcoming Refill Run-Outs</Text>
          {urgentRefills.slice(0, 4).map((r) => (
            <View key={r.medicationId} style={styles.refillRow}>
              <Text style={styles.refillName} numberOfLines={1}>
                {r.name} ({r.dosage})
              </Text>
              <Text
                style={[
                  styles.refillDays,
                  { color: r.urgency === 'CRITICAL' ? Colors.criticalText : Colors.mediumText },
                ]}
              >
                {r.daysUntilRunOut}d left ({r.pillsRemaining} pills)
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: Colors.card,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: Colors.border,
      padding: Spacing.md,
      marginBottom: Spacing.md,
      gap: Spacing.xs,
      ...Shadow.sm,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    title: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    riskBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
    riskBadgeText: { fontSize: 11, fontWeight: '800' },
    action: { fontSize: 12, color: Colors.textMain, lineHeight: 17 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 },
    driverChip: {
      backgroundColor: Colors.subtle,
      borderRadius: Radius.full,
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderWidth: 1,
      borderColor: Colors.border,
    },
    driverText: { fontSize: 10, color: Colors.textMuted, fontWeight: '600' },
    refillBox: {
      marginTop: Spacing.xs,
      paddingTop: Spacing.xs,
      borderTopWidth: 1,
      borderTopColor: Colors.border,
      gap: 4,
    },
    refillTitle: { fontSize: 11, fontWeight: '800', color: Colors.textMain },
    refillRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    refillName: { fontSize: 12, color: Colors.textMain, fontWeight: '600', flex: 1 },
    refillDays: { fontSize: 11, fontWeight: '800' },
  });
