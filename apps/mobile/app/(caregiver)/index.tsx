import React from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, ActivityIndicator, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuthStore } from '../../src/store/auth.store';
import { useCaregiverStore } from '../../src/store/caregiver.store';
import { useMedications, useAdherence, useWellness, useRiskAssessment } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { LinkedPatientsPanel } from '../../src/components/CareCircle';
import { RefillShoppingCard } from '../../src/components/RefillShoppingCard';
import { CaregiverSafeLocationBanner } from '../../src/components/SafeLocationCard';

export default function CaregiverDashboard() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const { user } = useAuthStore();
  const { selectedPatient: submitted, setSelectedPatient: setSubmitted } = useCaregiverStore();

  const { data: meds, isLoading: loadMeds, refetch: rMeds } = useMedications(submitted);
  const { data: adherence, isLoading: loadAdh, refetch: rAdh } = useAdherence(submitted);
  const { data: wellness, refetch: rWell } = useWellness(submitted);
  const { data: risk, refetch: rRisk } = useRiskAssessment(submitted);

  const loading = loadMeds || loadAdh;
  const refresh = () => { void rMeds(); void rAdh(); void rWell(); void rRisk(); };

  const stats = adherence?.stats ?? {};
  const riskLevel = risk?.assessment?.riskLevel;
  const riskColor = ({ CRITICAL: Colors.criticalText, HIGH: Colors.highText, MEDIUM: Colors.mediumText, LOW: Colors.lowText } as Record<string, string>)[riskLevel ?? 'LOW'] ?? Colors.lowText;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>❤️ Caregiver Dashboard</Text>
        <Text style={styles.sub}>Welcome, {user?.name?.split(' ')[0]}</Text>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={loading}
            onRefresh={refresh}
            tintColor={Colors.indigo}
            colors={[Colors.indigo]}
            progressBackgroundColor={Colors.card}
          />
        }
        showsVerticalScrollIndicator={false}
      >

        <LinkedPatientsPanel selected={submitted} onSelect={setSubmitted} />

        {/* Phase 23 — Unified Refill Shopping List across all linked parents */}
        <RefillShoppingCard />

        {!submitted ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>👥</Text>
            <Text style={styles.emptyTitle}>Link a Patient to Get Started</Text>
            <Text style={styles.emptySub}>Enter your patient's 6-character link code above to view their care status</Text>
          </View>
        ) : (
          <>
            {/* Phase 23 — Latest calm Safe Arrival Check-In */}
            <CaregiverSafeLocationBanner patientUsername={submitted} />

            {/* Drill-down to full Patient Detail & Timeline */}
            <TouchableOpacity
              style={styles.detailBanner}
              onPress={() => router.push(`/(caregiver)/patient/${encodeURIComponent(submitted)}` as never)}
              accessibilityRole="button"
              accessibilityLabel={`Open full care detail and timeline for ${submitted}`}
            >
              <Text style={styles.detailBannerText}>📋 Open Full Patient Detail & Timeline</Text>
              <Text style={styles.detailBannerArrow}>›</Text>
            </TouchableOpacity>

            {/* Risk Summary */}
            {risk && (
              <View style={[styles.riskCard, { borderLeftColor: riskColor }]}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.riskTitle}>Risk Assessment — @{submitted}</Text>
                  <Text style={[styles.riskLevel, { color: riskColor }]}>{riskLevel}</Text>
                  <Text style={styles.riskRec}>{risk.assessment?.recommendation}</Text>
                </View>
                <Text style={{ fontSize: 36 }}>
                  {riskLevel === 'CRITICAL' ? '🚨' : riskLevel === 'HIGH' ? '⚠️' : riskLevel === 'MEDIUM' ? '⚡' : '✅'}
                </Text>
              </View>
            )}

            {/* Wellness status */}
            <View style={[styles.wellCard, { backgroundColor: wellness?.isCheckedInToday ? Colors.takenBg : Colors.pendingBg }]}>
              <Text style={styles.wellEmoji}>{wellness?.isCheckedInToday ? '✅' : '⏳'}</Text>
              <View style={{ flex: 1, marginLeft: Spacing.md }}>
                <Text style={styles.wellTitle}>{wellness?.isCheckedInToday ? 'Daily check-in complete' : 'Wellness check-in pending'}</Text>
                {wellness?.isCheckedInToday && (
                  <Text style={styles.wellSub}>Mood: {wellness.todayCheckin?.mood}  •  Pain: {wellness.todayCheckin?.painLevel}/10</Text>
                )}
              </View>
            </View>

            {/* Adherence stats */}
            <View style={styles.statsRow}>
              <StatBox label="Adherence" value={`${stats.adherenceRate ?? 100}%`} color={Colors.teal} />
              <StatBox label="Taken" value={String(stats.takenLogs ?? 0)} color={Colors.takenText} />
              <StatBox label="Missed" value={String(stats.missedLogs ?? 0)} color={Colors.missedText} />
              <StatBox label="🔥 Streak" value={`${stats.streakDays ?? 0}d`} color={Colors.indigo} />
            </View>

            {/* Medications */}
            <Text style={styles.sectionTitle}>Active Medications</Text>
            {loadMeds ? <ActivityIndicator color={Colors.indigo} /> : (meds ?? []).length === 0
              ? <Text style={styles.noData}>No medications prescribed</Text>
              : (meds as Array<{ id: string; name: string; dosage: string; criticality: string; timeSlots: Array<{ slot: string }> }>).map(med => (
                <View key={med.id} style={styles.medRow}>
                  <View style={[styles.critDot, { backgroundColor: { critical: Colors.criticalText, high: Colors.highText, medium: Colors.mediumText, low: Colors.lowText }[med.criticality] ?? Colors.textMuted }]} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.medName}>{med.name} — {med.dosage}</Text>
                    <Text style={styles.medSlots}>{med.timeSlots?.map((s: { slot: string }) => s.slot).join(' · ')}</Text>
                  </View>
                  <Text style={styles.critLabel}>{med.criticality}</Text>
                </View>
              ))
            }
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function StatBox({ label, value, color }: { label: string; value: string; color: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.statBox}>
      <Text style={[styles.statVal, { color }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  content: { padding: Spacing.lg, paddingBottom: 40 },
  searchRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg },
  searchInput: { flex: 1, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.card },
  searchBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.md, paddingHorizontal: Spacing.md, justifyContent: 'center' },
  searchBtnText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.sm },
  riskCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.lg, marginBottom: Spacing.md, flexDirection: 'row', alignItems: 'center', borderLeftWidth: 4, ...Shadow.sm },
  riskTitle: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '600' },
  riskLevel: { fontSize: FontSize.xxl, fontWeight: '800', marginVertical: 2 },
  riskRec: { fontSize: FontSize.xs, color: Colors.textMuted },
  wellCard: { flexDirection: 'row', alignItems: 'center', borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.md },
  wellEmoji: { fontSize: 26 },
  wellTitle: { fontSize: FontSize.md, fontWeight: '700', color: Colors.textMain, marginLeft: Spacing.md },
  wellSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginLeft: Spacing.md, marginTop: 2 },
  statsRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
  statBox: { flex: 1, backgroundColor: Colors.card, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border, padding: Spacing.sm, alignItems: 'center', ...Shadow.sm },
  statVal: { fontSize: FontSize.lg, fontWeight: '800' },
  statLabel: { fontSize: 10, color: Colors.textMuted },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain, marginBottom: Spacing.sm },
  detailBanner: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    backgroundColor: Colors.indigo, borderRadius: Radius.md, paddingHorizontal: Spacing.md,
    paddingVertical: 12, marginBottom: Spacing.md, ...Shadow.sm,
  },
  detailBannerText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.sm },
  detailBannerArrow: { color: Colors.white, fontWeight: '900', fontSize: FontSize.lg },
  medRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.sm, ...Shadow.sm },
  critDot: { width: 10, height: 10, borderRadius: 5, marginRight: Spacing.sm },
  medName: { fontSize: FontSize.md, fontWeight: '700', color: Colors.textMain },
  medSlots: { fontSize: FontSize.xs, color: Colors.textMuted },
  critLabel: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '600' },
  emptyCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.xxl, alignItems: 'center', ...Shadow.sm },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain },
  emptySub: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.sm },
  noData: { color: Colors.textMuted, fontSize: FontSize.sm, textAlign: 'center', paddingVertical: Spacing.md },
});
