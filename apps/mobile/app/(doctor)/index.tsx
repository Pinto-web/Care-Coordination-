import React from 'react';
import { View, Text, StyleSheet, FlatList, ActivityIndicator, RefreshControl, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuthStore } from '../../src/store/auth.store';
import { useMyPatients, useDoctorSafetyQueue, useVerifyMedication, useReviewSideEffect } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';

type Patient = {
  id: string; name: string; email: string; patientUsername?: string;
  adherenceRate?: number; prescriptionsCount?: number;
  medications?: Array<{ id: string; name: string; criticality: string }>;
};

export default function DoctorPatientsScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const { user } = useAuthStore();
  const { data: patients, isLoading, refetch, isRefetching } = useMyPatients(user?.email);
  const { data: safetyQueue, refetch: refetchQueue } = useDoctorSafetyQueue(user?.role === 'doctor');
  const verifyMed = useVerifyMedication();
  const reviewSideEffect = useReviewSideEffect();

  const onRefresh = async () => {
    await Promise.all([refetch(), refetchQueue()]);
  };

  const handleVerifyOtc = async (medId: string, medName: string) => {
    try {
      await verifyMed.mutateAsync({ id: medId, note: 'Reviewed in Safety Queue' });
      Alert.alert('✅ Medication Verified', `${medName} marked as doctor-reviewed.`);
    } catch {
      Alert.alert('Error', 'Could not verify medication.');
    }
  };

  const handleReviewSideEffect = async (id: string, symptom: string) => {
    try {
      await reviewSideEffect.mutateAsync(id);
      Alert.alert('✅ Side Effect Reviewed', `Marked "${symptom}" as clinically reviewed.`);
    } catch {
      Alert.alert('Error', 'Could not mark side effect reviewed.');
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>⚕️ My Patients</Text>
        <Text style={styles.sub}>Dr. {user?.name}  •  {user?.specialization ?? 'General Medicine'}</Text>
      </View>
      {isLoading ? (
        <ActivityIndicator color={Colors.blue} size="large" style={{ marginTop: Spacing.xl }} />
      ) : (
        <FlatList
          data={(patients ?? []) as Patient[]}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void onRefresh(); }} tintColor={Colors.blue} colors={[Colors.blue]} progressBackgroundColor={Colors.card} />}
          ListHeaderComponent={
            safetyQueue && safetyQueue.totalFlagged > 0 ? (
              <View style={styles.queueCard}>
                <Text style={styles.queueTitle}>🛡️ Safety & Deprescribing Queue ({safetyQueue.totalFlagged})</Text>
                <Text style={styles.queueSub}>Assigned patients with unreviewed OTCs, polypharmacy, or clinical safety alerts</Text>
                {safetyQueue.items.slice(0, 5).map((q) => (
                  <View key={q.patientId} style={styles.queueRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.queuePatName}>{q.patientName} (@{q.patientUsername})</Text>
                      <Text style={styles.queueFlags}>{q.flags.join(' • ')}</Text>
                      {(q.unreviewedSideEffects ?? []).map((se) => (
                        <View key={se.id} style={styles.otcRow}>
                          <Text style={[styles.otcLabel, se.severity === 'Severe' && { color: Colors.criticalText }]}>
                            Side Effect: {se.symptom} ({se.severity}){se.linkedMedicationName ? ` • ${se.linkedMedicationName}` : ''}
                          </Text>
                          <TouchableOpacity
                            style={[styles.verifyBtn, { backgroundColor: Colors.indigo }]}
                            disabled={reviewSideEffect.isPending}
                            onPress={() => { void handleReviewSideEffect(se.id, se.symptom); }}
                          >
                            <Text style={styles.verifyBtnText}>✓ Reviewed</Text>
                          </TouchableOpacity>
                        </View>
                      ))}
                      {q.unreviewedOtcMedications.map((m) => (
                        <View key={m.id} style={styles.otcRow}>
                          <Text style={styles.otcLabel}>OTC: {m.name} {m.dosage}</Text>
                          <TouchableOpacity
                            style={styles.verifyBtn}
                            disabled={verifyMed.isPending}
                            onPress={() => { void handleVerifyOtc(m.id, m.name); }}
                          >
                            <Text style={styles.verifyBtnText}>✓ Verify</Text>
                          </TouchableOpacity>
                        </View>
                      ))}
                    </View>
                    <TouchableOpacity
                      style={styles.reviewBtn}
                      onPress={() => router.push(`/(doctor)/patient/${encodeURIComponent(q.patientUsername)}` as never)}
                    >
                      <Text style={styles.reviewBtnText}>Review ›</Text>
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            ) : undefined
          }
          ListEmptyComponent={() => (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyEmoji}>👥</Text>
              <Text style={styles.emptyTitle}>No patients assigned yet</Text>
              <Text style={styles.emptySub}>Patients select their doctor during onboarding</Text>
            </View>
          )}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={styles.patientCard}
              activeOpacity={0.85}
              onPress={() => {
                if (item.patientUsername) {
                  router.push(`/(doctor)/patient/${encodeURIComponent(item.patientUsername)}` as never);
                }
              }}
              accessibilityRole="button"
              accessibilityLabel={`Open clinical dossier for ${item.name}`}
            >
              <View style={styles.cardHeader}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{item.name?.charAt(0) ?? '?'}</Text>
                </View>
                <View style={{ flex: 1, marginLeft: Spacing.md }}>
                  <Text style={styles.patientName}>{item.name}</Text>
                  <Text style={styles.patientUsername}>@{item.patientUsername ?? item.email}</Text>
                </View>
                <View style={[styles.rateBadge, { backgroundColor: (item.adherenceRate ?? 100) >= 80 ? Colors.takenBg : Colors.pendingBg }]}>
                  <Text style={[styles.rateText, { color: (item.adherenceRate ?? 100) >= 80 ? Colors.takenText : Colors.pendingText }]}>
                    {item.adherenceRate ?? 100}%
                  </Text>
                </View>
              </View>
              {/* Medications */}
              <View style={styles.medsRow}>
                <Text style={styles.medsLabel}>{item.prescriptionsCount ?? 0} medications</Text>
                {(item.medications ?? []).slice(0, 3).map((m) => (
                  <View key={m.id} style={styles.medChip}>
                    <Text style={styles.medChipText}>{m.name}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.dossierLink}>Open Clinical Dossier ›</Text>
            </TouchableOpacity>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  list: { padding: Spacing.lg, paddingBottom: 40 },
  patientCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.lg, marginBottom: Spacing.md, ...Shadow.sm },
  cardHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.sm },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: Colors.blue, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 22, fontWeight: '800', color: Colors.white },
  patientName: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  patientUsername: { fontSize: FontSize.xs, color: Colors.textMuted },
  rateBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  rateText: { fontSize: FontSize.sm, fontWeight: '800' },
  medsRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.xs },
  medsLabel: { fontSize: FontSize.xs, color: Colors.textMuted, marginRight: Spacing.xs },
  medChip: { backgroundColor: Colors.blueLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
  medChipText: { fontSize: FontSize.xs, color: Colors.blueDark, fontWeight: '600' },
  dossierLink: { fontSize: FontSize.xs, color: Colors.blueDark, fontWeight: '700', marginTop: Spacing.sm, textAlign: 'right' },
  queueCard: { backgroundColor: Colors.highBg, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.highText, padding: Spacing.md, marginBottom: Spacing.md, gap: 6 },
  queueTitle: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.highText },
  queueSub: { fontSize: 11, color: Colors.textMuted, marginBottom: 4 },
  queueRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.sm, borderWidth: 1, borderColor: Colors.border },
  queuePatName: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.textMain },
  queueFlags: { fontSize: 11, color: Colors.highText, fontWeight: '700', marginTop: 2 },
  otcRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 6, gap: 8 },
  otcLabel: { fontSize: 11, color: Colors.textMain, fontWeight: '600', flex: 1 },
  verifyBtn: { backgroundColor: Colors.teal, paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  verifyBtnText: { color: Colors.white, fontSize: 10, fontWeight: '800' },
  reviewBtn: { backgroundColor: Colors.blueLight, paddingHorizontal: 10, paddingVertical: 6, borderRadius: Radius.full },
  reviewBtnText: { color: Colors.blueDark, fontSize: 11, fontWeight: '800' },
  emptyCard: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain },
  emptySub: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.sm },
});
