import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  ActivityIndicator, RefreshControl, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useHospitals, useDoctors, useHospitalOverview, useHospitalPatientDirectory,
  useAuditLogs, useMlMetrics, useRetrainMl,
} from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';

const AUDIT_ACTIONS = ['All', 'AUTH_LOGIN', 'PASSWORD_CHANGED', 'MEDICATION_CREATED', 'ML_MODEL_RETRAINED'] as const;

export default function HospitalAdminDashboard() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [selectedHospital, setSelectedHospital] = useState<string>('All');
  const [activeTab, setActiveTab] = useState<'doctors' | 'directory' | 'audit'>('doctors');
  const [auditFilter, setAuditFilter] = useState<string>('All');

  const { data: hospitals } = useHospitals();
  const { data: overview, isLoading: loadOv, refetch: refetchOv, isRefetching: refOv } = useHospitalOverview(selectedHospital);
  const { data: doctors, isLoading: loadD, refetch: refetchD, isRefetching: refD } = useDoctors(selectedHospital === 'All' ? undefined : selectedHospital);
  const { data: directory, isLoading: loadDir, refetch: refetchDir } = useHospitalPatientDirectory(selectedHospital);
  const { data: auditLogs = [], isLoading: loadAudit, refetch: refetchAudit } = useAuditLogs(auditFilter, activeTab === 'audit');
  const { data: mlMetrics, refetch: refetchMl } = useMlMetrics();
  const retrainMl = useRetrainMl();

  const refreshing = refOv || refD;
  const onRefresh = async () => {
    await Promise.all([refetchOv(), refetchD(), refetchDir(), refetchMl(), activeTab === 'audit' ? refetchAudit() : Promise.resolve()]);
  };

  const handleRetrain = async () => {
    try {
      const res = await retrainMl.mutateAsync();
      const hm = res?.ml?.holdout_metrics;
      Alert.alert(
        '🧠 Adaptive ML Retrain',
        res?.status === 'retrained'
          ? `Promoted ${res.ml?.model_version ?? 'new model'} using ${res.feedbackCount ?? 0} real caregiver labels (Macro F1: ${hm?.macro_f1 ?? '—'}, SEND Recall: ${hm?.send_recall !== undefined ? `${(hm.send_recall * 100).toFixed(1)}%` : '—'}).`
          : (res?.message ?? 'Retraining request completed.'),
      );
      if (activeTab === 'audit') void refetchAudit();
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not trigger ML retraining.';
      Alert.alert('ML Retrain', msg);
    }
  };

  const mlCore = mlMetrics?.ml;
  const mlStat = mlCore?.live_metrics ?? mlCore?.training_evaluation?.test_metrics;
  const mlP95 = mlCore?.live_telemetry && mlCore.live_telemetry.latency_ms.window_size > 0
    ? mlCore.live_telemetry.latency_ms.p95
    : mlCore?.training_evaluation?.inference_latency?.p95_ms;

  const hospitalNames = ['All', ...((hospitals as Array<{ name: string }> | undefined) ?? []).map((h) => h.name)];
  const risk = overview?.riskDistribution ?? { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
  const alerts = overview?.openAlerts ?? { total: 0, LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0, activeSos: 0 };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void onRefresh(); }} tintColor={Colors.teal} colors={[Colors.teal]} progressBackgroundColor={Colors.card} />}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.headerBar}>
          <Text style={styles.title}>🏥 Hospital Overview</Text>
          <Text style={styles.sub}>Operational analytics, doctors & non-clinical directory</Text>
        </View>

        {/* Privacy Boundary Banner */}
        <View style={styles.privacyBanner}>
          <Text style={styles.privacyTitle}>🔒 Non-Clinical Privacy Boundary</Text>
          <Text style={styles.privacyBody}>
            {overview?.privacyNotice ?? 'Aggregate operational metrics only. Prescriptions, diagnoses, and clinical notes are excluded by policy.'}
          </Text>
        </View>

        {/* Hospital Scope Filter */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll}>
          {hospitalNames.map((name) => {
            const active = selectedHospital === name;
            return (
              <TouchableOpacity
                key={name}
                style={[styles.filterChip, active && styles.filterChipActive]}
                onPress={() => setSelectedHospital(name)}
              >
                <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>{name}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* Aggregate KPI Grid */}
        {loadOv ? (
          <ActivityIndicator color={Colors.teal} style={{ marginVertical: Spacing.lg }} />
        ) : (
          <>
            <View style={styles.kpiGrid}>
              <KpiCard emoji="👴" label="Enrolled Patients" value={String(overview?.enrolledPatients ?? 0)} color={Colors.teal} />
              <KpiCard emoji="💊" label="Today Adherence" value={`${overview?.today.adherencePct ?? 100}%`} color={Colors.takenText} />
              <KpiCard emoji="💚" label="Check-in Rate" value={`${overview?.today.checkinCompletionPct ?? 0}%`} color={Colors.indigo} />
              <KpiCard
                emoji={alerts.activeSos > 0 ? '🚨' : '🔔'}
                label={alerts.activeSos > 0 ? `${alerts.activeSos} Active SOS` : 'Open Alerts'}
                value={String(alerts.total)}
                color={alerts.activeSos > 0 || alerts.CRITICAL > 0 ? Colors.criticalText : Colors.mediumText}
              />
            </View>

            {/* Risk Distribution Card */}
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Patient Risk Distribution (Aggregate)</Text>
              <View style={styles.riskRow}>
                <RiskPill label="LOW" count={risk.LOW} bg={Colors.lowBg} text={Colors.lowText} />
                <RiskPill label="MEDIUM" count={risk.MEDIUM} bg={Colors.mediumBg} text={Colors.mediumText} />
                <RiskPill label="HIGH" count={risk.HIGH} bg={Colors.highBg} text={Colors.highText} />
                <RiskPill label="CRITICAL" count={risk.CRITICAL} bg={Colors.criticalBg} text={Colors.criticalText} />
              </View>
            </View>

            {/* Closed-Loop Adaptive ML Retrain & Telemetry Card */}
            <View style={styles.mlCard}>
              <View style={styles.mlHeaderRow}>
                <View style={{ flex: 1 }}>
                  <View style={styles.mlTitleRow}>
                    <Text style={[styles.cardTitle, { marginBottom: 0 }]}>🧠 Adaptive Alert-Fatigue ML</Text>
                    {mlMetrics && (
                      <View
                        style={[
                          styles.mlStatusBadge,
                          {
                            backgroundColor:
                              mlMetrics.status === 'online'
                                ? Colors.takenBg
                                : mlMetrics.status === 'offline'
                                  ? Colors.mediumBg
                                  : Colors.subtle,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.mlStatusText,
                            {
                              color:
                                mlMetrics.status === 'online'
                                  ? Colors.takenText
                                  : mlMetrics.status === 'offline'
                                    ? Colors.mediumText
                                    : Colors.textMuted,
                            },
                          ]}
                        >
                          {mlMetrics.status === 'online' ? 'Online' : mlMetrics.status === 'offline' ? 'Offline' : 'Standby'}
                        </Text>
                      </View>
                    )}
                  </View>
                  <Text style={styles.rowSub}>
                    {mlCore
                      ? `${mlCore.algorithm ?? 'Calibrated ML'} • ${mlCore.model_version}`
                      : 'Calibrated alert-fatigue model (HIGH/CRITICAL/SOS always excluded).'}
                  </Text>
                  <Text style={styles.rowMeta}>
                    {mlMetrics?.eligibleFeedbackCount ?? 0} LOW/MEDIUM feedback label{(mlMetrics?.eligibleFeedbackCount ?? 0) === 1 ? '' : 's'} ready • HIGH/CRITICAL/SOS excluded
                  </Text>
                </View>
                <TouchableOpacity
                  style={[styles.retrainBtn, retrainMl.isPending && { opacity: 0.6 }]}
                  disabled={retrainMl.isPending}
                  onPress={() => { void handleRetrain(); }}
                >
                  <Text style={styles.retrainBtnText}>{retrainMl.isPending ? '…' : 'Retrain'}</Text>
                </TouchableOpacity>
              </View>

              {mlStat && (
                <View style={styles.mlMetricsRow}>
                  <View style={styles.mlMetricBox}>
                    <Text style={styles.mlMetricVal}>
                      {mlStat.macro_f1 !== undefined ? `${(mlStat.macro_f1 * 100).toFixed(1)}%` : '—'}
                    </Text>
                    <Text style={styles.mlMetricLabel}>Macro F1</Text>
                  </View>
                  <View style={styles.mlMetricBox}>
                    <Text style={[styles.mlMetricVal, { color: Colors.takenText }]}>
                      {mlStat.send_recall !== undefined ? `${(mlStat.send_recall * 100).toFixed(1)}%` : '—'}
                    </Text>
                    <Text style={styles.mlMetricLabel}>SEND Recall</Text>
                  </View>
                  <View style={styles.mlMetricBox}>
                    <Text style={[styles.mlMetricVal, { color: (mlStat.send_to_defer_rate ?? 0) <= 0.02 ? Colors.takenText : Colors.criticalText }]}>
                      {mlStat.send_to_defer_rate !== undefined ? `${(mlStat.send_to_defer_rate * 100).toFixed(1)}%` : '—'}
                    </Text>
                    <Text style={styles.mlMetricLabel}>SEND→DEFER</Text>
                  </View>
                  <View style={styles.mlMetricBox}>
                    <Text style={styles.mlMetricVal}>
                      {mlStat.brier_score !== undefined ? mlStat.brier_score.toFixed(2) : '—'}
                    </Text>
                    <Text style={styles.mlMetricLabel}>Brier{mlP95 !== undefined ? ` • ${mlP95.toFixed(0)}ms` : ''}</Text>
                  </View>
                </View>
              )}

              {mlCore?.live_telemetry && mlCore.live_telemetry.requests_total > 0 && (
                <Text style={styles.rowMeta}>
                  Live inferences: {mlCore.live_telemetry.requests_total} (SEND {(mlCore.live_telemetry.strategy_shares.SEND * 100).toFixed(0)}% • GROUP {(mlCore.live_telemetry.strategy_shares.GROUP * 100).toFixed(0)}% • DEFER {(mlCore.live_telemetry.strategy_shares.DEFER * 100).toFixed(0)}%)
                </Text>
              )}
            </View>
          </>
        )}

        {/* Roster Switcher: Doctors | Patient Directory | Security Audit Logs */}
        <View style={styles.segmentRow}>
          <TouchableOpacity
            style={[styles.segmentBtn, activeTab === 'doctors' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('doctors')}
          >
            <Text style={[styles.segmentText, activeTab === 'doctors' && styles.segmentTextActive]}>
              ⚕️ Doctors ({(doctors ?? []).length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentBtn, activeTab === 'directory' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('directory')}
          >
            <Text style={[styles.segmentText, activeTab === 'directory' && styles.segmentTextActive]}>
              📋 Patients ({(directory ?? []).length})
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.segmentBtn, activeTab === 'audit' && styles.segmentBtnActive]}
            onPress={() => setActiveTab('audit')}
          >
            <Text style={[styles.segmentText, activeTab === 'audit' && styles.segmentTextActive]}>
              🛡️ Audit Logs
            </Text>
          </TouchableOpacity>
        </View>

        {activeTab === 'doctors' ? (
          loadD ? (
            <ActivityIndicator color={Colors.teal} style={{ marginTop: Spacing.lg }} />
          ) : ((doctors ?? []) as Array<{ id: string; name: string; specialization?: string; hospital?: string; patientCount?: number }>).length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyEmoji}>⚕️</Text>
              <Text style={styles.emptyTitle}>No doctors registered in this scope</Text>
              <Text style={styles.emptySub}>Generate doctor verification codes in the Codes tab.</Text>
            </View>
          ) : (
            ((doctors ?? []) as Array<{ id: string; name: string; specialization?: string; hospital?: string; patientCount?: number }>).map((item) => (
              <View key={item.id} style={styles.listCard}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{item.name?.charAt(0) ?? 'D'}</Text>
                </View>
                <View style={{ flex: 1, marginLeft: Spacing.md }}>
                  <Text style={styles.rowTitle}>Dr. {item.name}</Text>
                  <Text style={styles.rowSub}>{item.specialization ?? 'General Medicine'} • {item.hospital ?? '—'}</Text>
                </View>
                <View style={styles.countBadge}>
                  <Text style={styles.countBadgeText}>{item.patientCount ?? 0} pts</Text>
                </View>
              </View>
            ))
          )
        ) : activeTab === 'directory' ? (
          loadDir ? (
            <ActivityIndicator color={Colors.teal} style={{ marginTop: Spacing.lg }} />
          ) : (directory ?? []).length === 0 ? (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyEmoji}>📋</Text>
              <Text style={styles.emptyTitle}>No enrolled patients in this scope</Text>
            </View>
          ) : (
            (directory ?? []).map((p) => (
              <View key={p.id} style={styles.listCard}>
                <View style={[styles.avatar, { backgroundColor: Colors.indigo }]}>
                  <Text style={styles.avatarText}>{p.name?.charAt(0).toUpperCase() ?? 'P'}</Text>
                </View>
                <View style={{ flex: 1, marginLeft: Spacing.md }}>
                  <Text style={styles.rowTitle}>{p.name}</Text>
                  <Text style={styles.rowSub}>
                    @{p.patientUsername ?? '—'} • {p.hospital ?? 'General Hospital'}
                  </Text>
                  <Text style={styles.rowMeta}>
                    Doctor: {p.assignedDoctorName ? `Dr. ${p.assignedDoctorName}` : 'Unassigned'} • Caregivers: {p.caregiverCount}
                  </Text>
                </View>
              </View>
            ))
          )
        ) : (
          <View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.filterScroll}>
              {AUDIT_ACTIONS.map((act) => {
                const active = auditFilter === act;
                return (
                  <TouchableOpacity
                    key={act}
                    style={[styles.filterChip, active && styles.filterChipActive]}
                    onPress={() => setAuditFilter(act)}
                  >
                    <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>{act}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            {loadAudit ? (
              <ActivityIndicator color={Colors.teal} style={{ marginTop: Spacing.lg }} />
            ) : auditLogs.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyEmoji}>🛡️</Text>
                <Text style={styles.emptyTitle}>No audit entries match this filter</Text>
              </View>
            ) : (
              auditLogs.slice(0, 40).map((log) => (
                <View key={log.id} style={styles.listCard}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.rowTitle}>{log.action}</Text>
                    <Text style={styles.rowSub}>
                      {log.actorName ? `${log.actorName} (${log.actorRole ?? ''})` : log.actorEmail ?? log.actorId ?? 'System'}
                      {log.resourceType ? ` • ${log.resourceType}` : ''}
                    </Text>
                    <Text style={styles.rowMeta}>
                      {new Date(log.createdAt).toLocaleString()}{log.ipAddress ? ` • ${log.ipAddress}` : ''}
                    </Text>
                  </View>
                </View>
              ))
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

function KpiCard({ emoji, label, value, color }: { emoji: string; label: string; value: string; color: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.kpiCard}>
      <Text style={styles.kpiEmoji}>{emoji}</Text>
      <Text style={[styles.kpiVal, { color }]}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
    </View>
  );
}

function RiskPill({ label, count, bg, text }: { label: string; count: number; bg: string; text: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.riskPill, { backgroundColor: bg }]}>
      <Text style={[styles.riskCount, { color: text }]}>{count}</Text>
      <Text style={[styles.riskLabel, { color: text }]}>{label}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  content: { padding: Spacing.lg, paddingBottom: 48 },
  headerBar: { marginBottom: Spacing.md },
  title: { fontSize: FontSize.xxl, fontWeight: '900', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted, marginTop: 2 },
  privacyBanner: {
    backgroundColor: Colors.indigoLight, borderRadius: Radius.md, padding: Spacing.md,
    borderLeftWidth: 4, borderLeftColor: Colors.indigo, marginBottom: Spacing.md,
  },
  privacyTitle: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.indigoDark },
  privacyBody: { fontSize: 12, color: Colors.textMain, marginTop: 2, lineHeight: 17 },
  filterScroll: { marginBottom: Spacing.md },
  filterChip: {
    borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full,
    paddingHorizontal: 14, paddingVertical: 7, marginRight: Spacing.xs, backgroundColor: Colors.card,
  },
  filterChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  filterChipText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted },
  filterChipTextActive: { color: Colors.white },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.md },
  kpiCard: {
    width: '48%', backgroundColor: Colors.card, borderRadius: Radius.md,
    borderWidth: 1, borderColor: Colors.border,
    padding: Spacing.md, alignItems: 'center', ...Shadow.sm,
  },
  kpiEmoji: { fontSize: 20, marginBottom: 2 },
  kpiVal: { fontSize: FontSize.xxl, fontWeight: '800' },
  kpiLabel: { fontSize: 11, color: Colors.textMuted, fontWeight: '600', textAlign: 'center', marginTop: 2 },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
  mlCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.md, gap: Spacing.sm, ...Shadow.sm },
  mlHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  mlTitleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, flexWrap: 'wrap' },
  mlStatusBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: Radius.full },
  mlStatusText: { fontSize: 10, fontWeight: '800' },
  mlMetricsRow: { flexDirection: 'row', gap: Spacing.xs },
  mlMetricBox: { flex: 1, backgroundColor: Colors.subtle, borderRadius: Radius.md, paddingVertical: 8, paddingHorizontal: 6, alignItems: 'center' },
  mlMetricVal: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
  mlMetricLabel: { fontSize: 10, fontWeight: '600', color: Colors.textMuted, marginTop: 2, textAlign: 'center' },
  retrainBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.full, paddingHorizontal: 14, paddingVertical: 9 },
  retrainBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
  cardTitle: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain, marginBottom: Spacing.sm },
  riskRow: { flexDirection: 'row', gap: Spacing.xs },
  riskPill: { flex: 1, borderRadius: Radius.md, paddingVertical: 10, alignItems: 'center' },
  riskCount: { fontSize: FontSize.lg, fontWeight: '900' },
  riskLabel: { fontSize: 10, fontWeight: '800', marginTop: 2 },
  segmentRow: { flexDirection: 'row', backgroundColor: Colors.subtle, borderRadius: Radius.full, padding: 4, marginBottom: Spacing.md },
  segmentBtn: { flex: 1, paddingVertical: 10, borderRadius: Radius.full, alignItems: 'center' },
  segmentBtnActive: { backgroundColor: Colors.teal },
  segmentText: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.textMuted },
  segmentTextActive: { color: Colors.white },
  listCard: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.card,
    borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.sm, ...Shadow.sm,
  },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: Colors.teal, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 18, fontWeight: '800', color: Colors.white },
  rowTitle: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  rowSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  rowMeta: { fontSize: 11, color: Colors.textLight, marginTop: 2 },
  countBadge: { backgroundColor: Colors.tealLight, paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  countBadgeText: { fontSize: FontSize.xs, color: Colors.tealDark, fontWeight: '700' },
  emptyCard: { alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl, backgroundColor: Colors.card, borderRadius: Radius.lg },
  emptyEmoji: { fontSize: 42, marginBottom: Spacing.sm },
  emptyTitle: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  emptySub: { fontSize: FontSize.xs, color: Colors.textMuted, textAlign: 'center', marginTop: 4 },
});
