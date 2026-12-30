import React from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../../src/store/auth.store';
import { useAdherence } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { VitalsTrendsCard } from '../../src/components/VitalsTrendsCard';
import { VisitSummaryButton } from '../../src/components/VisitSummaryButton';
import { ProactiveForecastCard } from '../../src/components/ProactiveForecastCard';

export default function AdherenceScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user } = useAuthStore();
  const pUsername = user?.patientUsername ?? '';
  const { data, isLoading, refetch, isRefetching } = useAdherence(pUsername);

  const stats = data?.stats ?? {};
  const last7Days = data?.last7Days ?? [];
  const logs = (data?.logs ?? []).slice(0, 20) as Array<{ id: string; medicationName: string; slot: string; date: string; status: string; scheduledTime: string; confirmedAt?: string }>;

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color={Colors.teal} /></View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <Text style={styles.title}>📊 Adherence</Text>
        <Text style={styles.sub}>Medication adherence tracking</Text>
      </View>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.teal} colors={[Colors.teal]} progressBackgroundColor={Colors.card} />}
        showsVerticalScrollIndicator={false}
      >
        {/* Big Rate */}
        <View style={styles.rateCard}>
          <Text style={styles.rateValue}>{stats.adherenceRate ?? 100}%</Text>
          <Text style={styles.rateLabel}>Overall Adherence Rate</Text>
          <View style={styles.rateBar}>
            <View style={[styles.rateBarFill, { width: `${stats.adherenceRate ?? 100}%`, backgroundColor: Colors.white }]} />
          </View>
          <View style={styles.rateStats}>
            <MiniStat label="Taken" value={stats.takenLogs ?? 0} color={Colors.white} />
            <MiniStat label="Missed" value={stats.missedLogs ?? 0} color={Colors.white} />
            <MiniStat label="Pending" value={stats.pendingLogs ?? 0} color={Colors.white} />
            <MiniStat label="Streak" value={`🔥 ${stats.streakDays ?? 0}d`} color={Colors.white} />
          </View>
        </View>

        {/* Printable / Shareable Doctor Visit Summary, 48h Forecast & 7d/14d/30d Vitals Trends (Phase 20–21) */}
        {pUsername ? <VisitSummaryButton patientUsername={pUsername} label="🩺 Print / Share Doctor Visit Sheet" /> : null}
        {pUsername ? <ProactiveForecastCard patientUsername={pUsername} /> : null}
        {pUsername ? <VitalsTrendsCard patientUsername={pUsername} /> : null}

        {/* 7-Day Chart */}
        <Text style={styles.sectionTitle}>Last 7 Days</Text>
        <View style={styles.chartCard}>
          {last7Days.map((day: { date: string; dayName: string; rate: number; taken: number; total: number; hasDoses: boolean }) => (
            <View key={day.date} style={styles.dayCol}>
              <Text style={styles.dayRate}>{day.hasDoses ? `${day.rate}%` : '—'}</Text>
              <View style={styles.dayBarBg}>
                <View style={[styles.dayBarFill, { height: `${Math.max(day.rate, 2)}%`, backgroundColor: getRateColor(day.rate, Colors) }]} />
              </View>
              <Text style={styles.dayName}>{day.dayName}</Text>
            </View>
          ))}
        </View>

        {/* Log History */}
        <Text style={styles.sectionTitle}>Recent Logs</Text>
        {logs.length === 0 ? (
          <View style={styles.emptyCard}><Text style={styles.emptyText}>No log entries yet</Text></View>
        ) : (
          logs.map(log => {
            const statusStyle = log.status === 'taken' ? styles.taken : log.status === 'missed' ? styles.missed : styles.pending;
            return (
              <View key={log.id} style={[styles.logRow, statusStyle]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.logName}>{log.medicationName}</Text>
                  <Text style={styles.logMeta}>{log.slot}  •  {log.date}  •  {log.scheduledTime}</Text>
                </View>
                <Text style={styles.logStatus}>{log.status.toUpperCase()}</Text>
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function MiniStat({ label, value, color }: { label: string; value: number | string; color: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.miniStatItem}>
      <Text style={[styles.miniStatVal, { color }]}>{value}</Text>
      <Text style={styles.miniStatLabel}>{label}</Text>
    </View>
  );
}

const getRateColor = (rate: number, colors: ThemeColors) =>
  rate >= 80 ? colors.takenText : rate >= 60 ? colors.pendingText : colors.missedText;

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  content: { padding: Spacing.lg, paddingBottom: 32 },
  rateCard: { backgroundColor: Colors.teal, borderRadius: Radius.lg, padding: Spacing.xl, alignItems: 'center', marginBottom: Spacing.lg, ...Shadow.lg },
  rateValue: { fontSize: 56, fontWeight: '900', color: Colors.white },
  rateLabel: { fontSize: FontSize.md, color: 'rgba(255,255,255,0.8)', marginBottom: Spacing.md },
  rateBar: { width: '100%', height: 8, backgroundColor: 'rgba(255,255,255,0.3)', borderRadius: 4, overflow: 'hidden', marginBottom: Spacing.md },
  rateBarFill: { height: '100%', borderRadius: 4 },
  rateStats: { flexDirection: 'row', gap: Spacing.lg },
  miniStatItem: { alignItems: 'center' },
  miniStatVal: { fontSize: FontSize.xl, fontWeight: '800' },
  miniStatLabel: { fontSize: FontSize.xs, color: 'rgba(255,255,255,0.7)' },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain, marginBottom: Spacing.sm, marginTop: Spacing.sm },
  chartCard: { flexDirection: 'row', backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.lg, gap: Spacing.xs, alignItems: 'flex-end', height: 160, ...Shadow.sm },
  dayCol: { flex: 1, alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
  dayRate: { fontSize: 9, color: Colors.textMuted, marginBottom: 4 },
  dayBarBg: { width: '70%', flex: 1, backgroundColor: Colors.subtle, borderRadius: 4, overflow: 'hidden', justifyContent: 'flex-end' },
  dayBarFill: { width: '100%', borderRadius: 4 },
  dayName: { fontSize: 10, color: Colors.textMuted, marginTop: 4, fontWeight: '600' },
  logRow: { flexDirection: 'row', alignItems: 'center', borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.sm, borderLeftWidth: 4 },
  taken: { backgroundColor: Colors.takenBg, borderLeftColor: Colors.takenText },
  missed: { backgroundColor: Colors.missedBg, borderLeftColor: Colors.missedText },
  pending: { backgroundColor: Colors.pendingBg, borderLeftColor: Colors.pendingText },
  logName: { fontSize: FontSize.md, fontWeight: '700', color: Colors.textMain },
  logMeta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  logStatus: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.textMain },
  emptyCard: { backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.xl, alignItems: 'center' },
  emptyText: { color: Colors.textMuted, fontSize: FontSize.md },
});
