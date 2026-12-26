import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, ScrollView } from 'react-native';
import { useRiskTrends, type RiskTrendPoint } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

type MetricKey = 'adherencePct' | 'bpSystolic' | 'bloodGlucose' | 'spo2' | 'painLevel';

const METRICS: Array<{ key: MetricKey; label: string; unit: string; max: number }> = [
  { key: 'adherencePct', label: 'Adherence', unit: '%', max: 100 },
  { key: 'bpSystolic', label: 'BP Sys', unit: 'mmHg', max: 200 },
  { key: 'bloodGlucose', label: 'Glucose', unit: 'mg/dL', max: 300 },
  { key: 'spo2', label: 'SpO2', unit: '%', max: 100 },
  { key: 'painLevel', label: 'Pain', unit: '/10', max: 10 },
];

const WINDOWS: Array<7 | 14 | 30> = [7, 14, 30];

function barColor(metric: MetricKey, val: number, Colors: ThemeColors): string {
  switch (metric) {
    case 'adherencePct':
      return val >= 80 ? Colors.takenText : val >= 60 ? Colors.pendingText : Colors.missedText;
    case 'bpSystolic':
      return val >= 160 ? Colors.criticalText : val >= 140 ? Colors.mediumText : Colors.teal;
    case 'bloodGlucose':
      return val >= 240 || val < 70 ? Colors.criticalText : val >= 180 ? Colors.mediumText : Colors.teal;
    case 'spo2':
      return val < 92 ? Colors.criticalText : val < 95 ? Colors.mediumText : Colors.takenText;
    case 'painLevel':
      return val >= 7 ? Colors.criticalText : val >= 4 ? Colors.mediumText : Colors.teal;
  }
}

export function VitalsTrendsCard({ patientUsername }: { patientUsername: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [days, setDays] = useState<7 | 14 | 30>(14);
  const [metric, setMetric] = useState<MetricKey>('adherencePct');

  const { data, isLoading } = useRiskTrends(patientUsername, days);
  const meta = METRICS.find((m) => m.key === metric)!;
  const points = data?.points ?? [];
  const validValues = points
    .map((p) => p[metric])
    .filter((v): v is number => typeof v === 'number');
  const maxVal = Math.max(meta.max, ...validValues, 1);

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>📈 Vitals & Adherence Trends</Text>
          <Text style={styles.sub}>
            {data?.summary
              ? `${data.summary.avgAdherencePct ?? '—'}% avg adherence • ${data.summary.checkinDays}/${days} check-in days`
              : `Last ${days} days`}
          </Text>
        </View>
        <View style={styles.winRow}>
          {WINDOWS.map((w) => (
            <TouchableOpacity
              key={w}
              style={[styles.winBtn, days === w && styles.winBtnActive]}
              onPress={() => setDays(w)}
            >
              <Text style={[styles.winText, days === w && styles.winTextActive]}>{w}d</Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.metricScroll}>
        {METRICS.map((m) => {
          const active = metric === m.key;
          return (
            <TouchableOpacity
              key={m.key}
              style={[styles.metricChip, active && styles.metricChipActive]}
              onPress={() => setMetric(m.key)}
            >
              <Text style={[styles.metricText, active && styles.metricTextActive]}>{m.label}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>

      {isLoading ? (
        <ActivityIndicator color={Colors.teal} style={{ marginVertical: Spacing.lg }} />
      ) : validValues.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyText}>No {meta.label.toLowerCase()} readings recorded in the last {days} days.</Text>
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chartRow}>
          {points.map((pt: RiskTrendPoint) => {
            const raw = pt[metric];
            const hasVal = typeof raw === 'number';
            const heightPct = hasVal ? Math.max(6, Math.min(100, (raw / maxVal) * 100)) : 0;
            return (
              <View key={pt.date} style={[styles.barCol, { width: days === 30 ? 22 : days === 14 ? 30 : 42 }]}>
                <Text style={styles.barVal} numberOfLines={1}>
                  {hasVal ? String(raw) : '·'}
                </Text>
                <View style={styles.barTrack}>
                  {hasVal && (
                    <View
                      style={[
                        styles.barFill,
                        {
                          height: `${heightPct}%`,
                          backgroundColor: barColor(metric, raw, Colors),
                        },
                      ]}
                    />
                  )}
                </View>
                <Text style={styles.barLabel} numberOfLines={1}>
                  {pt.label.slice(3)}
                </Text>
              </View>
            );
          })}
        </ScrollView>
      )}

      {data?.summary?.latestVitals && (
        <View style={styles.vitalsStrip}>
          <Text style={styles.vitalsStripText}>
            Latest ({data.summary.latestVitals.date}):
            {data.summary.latestVitals.bpSystolic != null
              ? ` BP ${data.summary.latestVitals.bpSystolic}/${data.summary.latestVitals.bpDiastolic ?? '—'}`
              : ''}
            {data.summary.latestVitals.bloodGlucose != null ? ` • Glu ${data.summary.latestVitals.bloodGlucose}` : ''}
            {data.summary.latestVitals.spo2 != null ? ` • SpO2 ${data.summary.latestVitals.spo2}%` : ''}
            {data.summary.latestVitals.painLevel != null ? ` • Pain ${data.summary.latestVitals.painLevel}/10` : ''}
          </Text>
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
      ...Shadow.sm,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.sm },
    title: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    winRow: { flexDirection: 'row', backgroundColor: Colors.subtle, borderRadius: Radius.full, padding: 2 },
    winBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: Radius.full },
    winBtnActive: { backgroundColor: Colors.teal },
    winText: { fontSize: 11, fontWeight: '700', color: Colors.textMuted },
    winTextActive: { color: Colors.white },
    metricScroll: { marginBottom: Spacing.sm },
    metricChip: {
      borderWidth: 1,
      borderColor: Colors.border,
      borderRadius: Radius.full,
      paddingHorizontal: 10,
      paddingVertical: 5,
      marginRight: 6,
      backgroundColor: Colors.subtle,
    },
    metricChipActive: { backgroundColor: Colors.indigo, borderColor: Colors.indigo },
    metricText: { fontSize: 11, fontWeight: '700', color: Colors.textMuted },
    metricTextActive: { color: Colors.white },
    chartRow: { flexDirection: 'row', alignItems: 'flex-end', height: 124, gap: 4, paddingTop: 4 },
    barCol: { alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
    barVal: { fontSize: 9, color: Colors.textMuted, marginBottom: 3, fontWeight: '700' },
    barTrack: {
      width: '72%',
      flex: 1,
      backgroundColor: Colors.subtle,
      borderRadius: 4,
      overflow: 'hidden',
      justifyContent: 'flex-end',
    },
    barFill: { width: '100%', borderRadius: 4 },
    barLabel: { fontSize: 9, color: Colors.textMuted, marginTop: 4, fontWeight: '600' },
    emptyBox: { paddingVertical: Spacing.md, alignItems: 'center' },
    emptyText: { fontSize: FontSize.xs, color: Colors.textMuted, textAlign: 'center' },
    vitalsStrip: {
      marginTop: Spacing.sm,
      paddingTop: Spacing.xs,
      borderTopWidth: 1,
      borderTopColor: Colors.border,
    },
    vitalsStripText: { fontSize: 11, color: Colors.textMuted, fontWeight: '600' },
  });
