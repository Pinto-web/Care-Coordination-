import React, { useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  RefreshControl, ActivityIndicator, Alert, Modal, TextInput, Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  useCaregiverPatientDetail, useSubmitAlertFeedback, useMedications,
  useAdherence, useConfirmIntake, useAddMedication, useCheckInteractions,
  useFetchClinicalReport, type FeedbackLabel, type DrugInteractionWarning,
} from '../../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../../src/theme';
import { RecordsSection } from '../../../src/components/RecordsSection';
import { AllergiesSection } from '../../../src/components/AllergiesSection';
import { MlExplainBadge } from '../../../src/components/MlExplainBadge';
import { VitalsTrendsCard } from '../../../src/components/VitalsTrendsCard';
import { VisitSummaryButton } from '../../../src/components/VisitSummaryButton';
import { ProactiveForecastCard } from '../../../src/components/ProactiveForecastCard';
import { CareHandoffCard } from '../../../src/components/CareHandoffCard';
import { MedicalIdCard } from '../../../src/components/MedicalIdCard';
import { SideEffectSection } from '../../../src/components/SideEffectModal';
import { CaregiverSafeLocationBanner } from '../../../src/components/SafeLocationCard';
import { CLINICAL_EVENT_LABELS } from '../../../src/utils/eventLabels';

const FEEDBACK_TEXT: Record<FeedbackLabel, string> = {
  acted: '✅ Acted',
  not_acted: '⏸️ Not acted',
  not_relevant: '🔕 Not relevant',
};

const OTC_SLOTS = [
  { slot: 'Morning', time: '08:00 AM' },
  { slot: 'Afternoon', time: '01:00 PM' },
  { slot: 'Evening', time: '06:00 PM' },
  { slot: 'Night', time: '09:00 PM' },
] as const;

export default function CaregiverPatientDetailScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const params = useLocalSearchParams<{ patientUsername?: string }>();
  const username = params.patientUsername ? decodeURIComponent(params.patientUsername) : '';

  const { data, isLoading, refetch, isRefetching } = useCaregiverPatientDetail(username);
  const { data: meds, refetch: refetchMeds } = useMedications(username);
  const { data: adherence, refetch: refetchAdh } = useAdherence(username);
  const feedbackMutation = useSubmitAlertFeedback();
  const confirmMutation = useConfirmIntake();
  const addMedMutation = useAddMedication();
  const checkInteractions = useCheckInteractions();
  const reportMutation = useFetchClinicalReport();

  const [overrideKey, setOverrideKey] = useState<string | null>(null);
  const [otcOpen, setOtcOpen] = useState(false);
  const [otcName, setOtcName] = useState('');
  const [otcDosage, setOtcDosage] = useState('');
  const [otcSlot, setOtcSlot] = useState<typeof OTC_SLOTS[number]>(OTC_SLOTS[0]);
  const [otcWarnings, setOtcWarnings] = useState<DrugInteractionWarning[]>([]);
  const [otcResolvedIngredients, setOtcResolvedIngredients] = useState<string[]>([]);
  const [otcBlocked, setOtcBlocked] = useState(false);

  const now = new Date();
  const deviceTodayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const todayStr = (data?.today?.date as string | undefined) ?? deviceTodayStr;
  const takenToday = useMemo(() => {
    const logs = (adherence?.logs as Array<{ medicationId?: string; slot: string; date: string; status: string }> | undefined) ?? [];
    return new Set(
      logs
        .filter((l) => l.date === todayStr && l.status === 'taken' && l.medicationId)
        .map((l) => `${l.medicationId}:${l.slot}`),
    );
  }, [adherence?.logs, todayStr]);

  const refreshAll = async () => {
    await Promise.all([refetch(), refetchMeds(), refetchAdh()]);
  };

  const handleQuickFeedback = async (alertId: string, label: FeedbackLabel) => {
    try {
      await feedbackMutation.mutateAsync({ id: alertId, label });
      void refetch();
    } catch {
      Alert.alert('Error', 'Could not save feedback.');
    }
  };

  const handleCaregiverOverride = (medId: string, medName: string, slot: string, nfcCode?: string) => {
    Alert.alert(
      'Caregiver Dose Override',
      `Mark ${medName} (${slot}) as taken on behalf of ${username}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Confirm Taken',
          onPress: async () => {
            const key = `${medId}:${slot}`;
            setOverrideKey(key);
            try {
              await confirmMutation.mutateAsync({
                id: medId,
                slot,
                nfcTag: nfcCode ?? `OTC-${medId.slice(0, 6)}`,
                confirmationMethod: 'caregiver_override',
              });
              await refreshAll();
              Alert.alert('✅ Dose Recorded', `${medName} (${slot}) marked taken via caregiver override.`);
            } catch (err: unknown) {
              const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not record dose override.';
              Alert.alert('Error', msg);
            } finally {
              setOverrideKey(null);
            }
          },
        },
      ],
    );
  };

  const closeOtcModal = () => {
    setOtcOpen(false);
    setOtcWarnings([]);
    setOtcResolvedIngredients([]);
    setOtcBlocked(false);
  };

  const clearOtcSafety = () => {
    setOtcBlocked(false);
    setOtcWarnings([]);
  };

  const saveOtcNow = async () => {
    try {
      await addMedMutation.mutateAsync({
        patientUsername: username,
        name: otcName.trim(),
        dosage: otcDosage.trim(),
        category: 'OTC / Supplement',
        prescribedByDoctor: 'Caregiver (OTC)',
        criticality: 'low',
        mealRelation: 'After Meal',
        nfcCode: `OTC-${Date.now().toString().slice(-6)}`,
        timeSlots: [{ slot: otcSlot.slot, time: otcSlot.time }],
      });
      const addedName = otcName.trim();
      setOtcOpen(false);
      setOtcName('');
      setOtcDosage('');
      setOtcWarnings([]);
      setOtcResolvedIngredients([]);
      setOtcBlocked(false);
      await refreshAll();
      Alert.alert('✅ OTC Entry Added', `${addedName} added to ${username}'s schedule.`);
    } catch (err: unknown) {
      const data = (err as { response?: { data?: { error?: string; warnings?: DrugInteractionWarning[]; requiresDoctorApproval?: boolean } } })?.response?.data;
      if (data?.warnings?.length) setOtcWarnings(data.warnings);
      if (data?.requiresDoctorApproval) setOtcBlocked(true);
      const msg = data?.error ?? 'Could not add OTC medication.';
      Alert.alert(data?.requiresDoctorApproval ? '🚫 Doctor Approval Required' : 'Error', msg);
    }
  };

  const handleAddOtc = async () => {
    if (!otcName.trim() || !otcDosage.trim()) {
      Alert.alert('Missing fields', 'Enter both medicine/supplement name and dosage.');
      return;
    }
    try {
      const check = await checkInteractions.mutateAsync({
        patientUsername: username,
        medicationName: otcName.trim(),
        dosage: otcDosage.trim(),
        timeSlots: [{ slot: otcSlot.slot, time: otcSlot.time }],
      });
      const found = check.warnings ?? [];
      setOtcWarnings(found);
      setOtcResolvedIngredients(check.normalizedDrug?.genericIngredients ?? []);
      if (check.caregiverBlocked || check.hasHighSeverity) {
        setOtcBlocked(true);
        const msg = found.map((w) => `[${w.severity}] ${w.summary}`).join('\n\n');
        Alert.alert(
          '🚫 Assigned Doctor Approval Required',
          `${msg}\n\nHigh-severity medication conflicts cannot be added as caregiver OTC entries. Please consult the patient's assigned doctor.`,
        );
        return;
      }
      setOtcBlocked(false);
      if (found.length > 0) {
        const msg = found.map((w) => `[${w.severity}] ${w.summary}\n${w.guidance}`).join('\n\n');
        const suggested = found.find((w) => w.type === 'TIMING_SPACING' && w.recommendedSlot)?.recommendedSlot;
        const suggestedSlotObj = suggested ? OTC_SLOTS.find((s) => s.slot === suggested) : undefined;
        Alert.alert('⚠️ Medication Safety Caution', `${msg}\n\nStill add ${otcName.trim()}?`, [
          { text: 'Cancel', style: 'cancel' },
          ...(suggestedSlotObj ? [{
            text: `Switch to ${suggestedSlotObj.slot}`,
            onPress: () => {
              setOtcSlot(suggestedSlotObj);
              setOtcWarnings((prev) => prev.filter((w) => w.type !== 'TIMING_SPACING'));
            },
          }] : []),
          { text: 'Add Anyway', style: 'destructive', onPress: () => { void saveOtcNow(); } },
        ]);
        return;
      }
    } catch {
      // proceed if pre-check unavailable; server enforces role-gated safety policy
    }
    await saveOtcNow();
  };

  const handleExportReport = async () => {
    try {
      const report = await reportMutation.mutateAsync(username);
      await Share.share({
        title: `MedCare 30-Day Clinical Summary — ${username}`,
        message: report.summaryText,
      });
    } catch {
      Alert.alert('Error', 'Could not generate clinical visit report.');
    }
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color={Colors.indigo} /></View>
      </SafeAreaView>
    );
  }

  const patient = data?.patient;
  const open = data?.openSituation;
  const today = data?.today;
  const activeSos = open?.activeSos;
  const openConcern = open?.openConcern;
  const risk = open?.riskAssessment;

  const situationStyle = activeSos
    ? { bg: Colors.criticalBg, border: Colors.criticalText, emoji: '🚨', heading: 'Active Emergency SOS', body: activeSos.message }
    : openConcern
    ? { bg: Colors.highBg, border: Colors.highText, emoji: '⚠️', heading: `Open Care Situation (${openConcern.severity})`, body: openConcern.message }
    : { bg: Colors.takenBg, border: Colors.takenText, emoji: '✅', heading: 'No Open Care Concerns', body: risk?.recommendation ?? 'Routine operating normally today.' };

  return (
    <SafeAreaView style={styles.safe}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back to Caregiver Dashboard">
          <Text style={styles.backText}>← Back</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>{patient?.name ?? username}</Text>
          <Text style={styles.sub}>
            @{patient?.patientUsername ?? username}
            {patient?.assignedDoctorName ? ` • Dr. ${patient.assignedDoctorName}` : ''}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refreshAll(); }} tintColor={Colors.indigo} colors={[Colors.indigo]} progressBackgroundColor={Colors.card} />}
        showsVerticalScrollIndicator={false}
      >
        {/* CARD #1: Open Care Situation */}
        <View style={[styles.situationCard, { backgroundColor: situationStyle.bg, borderLeftColor: situationStyle.border }]}>
          <View style={styles.situationTop}>
            <Text style={styles.situationEmoji}>{situationStyle.emoji}</Text>
            <View style={{ flex: 1 }}>
              <Text style={[styles.situationTitle, { color: situationStyle.border }]}>{situationStyle.heading}</Text>
              <Text style={styles.situationBody}>{situationStyle.body}</Text>
            </View>
          </View>
          {openConcern && !activeSos && (
            <MlExplainBadge
              strategy={openConcern.alertStrategy}
              confidence={openConcern.mlConfidence}
              reasoning={openConcern.mlReasoning}
              topFactorsJson={openConcern.mlTopFactorsJson}
            />
          )}
          {(activeSos || openConcern) && (
            <TouchableOpacity
              style={[styles.goAlertsBtn, { backgroundColor: activeSos ? Colors.emergency : Colors.indigo }]}
              onPress={() => router.push('/(caregiver)/alerts' as never)}
            >
              <Text style={styles.goAlertsText}>Respond in Alerts Tab →</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* 1-Tap 30-Day Clinical Visit Report */}
        <TouchableOpacity
          style={styles.reportBtn}
          disabled={reportMutation.isPending}
          onPress={() => { void handleExportReport(); }}
        >
          <Text style={styles.reportBtnText}>
            {reportMutation.isPending ? 'Generating Report…' : '📄 Export 30-Day Clinical Visit Report'}
          </Text>
        </TouchableOpacity>

        {/* 1-Tap Visit Summary Sheet, Safe Arrival, Vitals Trends, 48h Forecast, Shift Handoff, Medical ID & Side Effects */}
        {username ? <CaregiverSafeLocationBanner patientUsername={username} /> : null}
        {username ? <VisitSummaryButton patientUsername={username} /> : null}
        {username ? <MedicalIdCard patientUsername={username} editable /> : null}
        {username ? <SideEffectSection patientUsername={username} /> : null}
        {username ? <ProactiveForecastCard patientUsername={username} /> : null}
        {username ? <VitalsTrendsCard patientUsername={username} /> : null}
        {username ? <CareHandoffCard patientUsername={username} /> : null}

        {/* Today's Snapshot */}
        <Text style={styles.sectionTitle}>Today's Care Snapshot</Text>
        <View style={styles.statsRow}>
          <MiniBox label="Taken" value={String(today?.taken ?? 0)} color={Colors.takenText} />
          <MiniBox label="Missed" value={String(today?.missed ?? 0)} color={Colors.missedText} />
          <MiniBox label="Pending" value={String(today?.pending ?? 0)} color={Colors.pendingText} />
          <MiniBox label="Mood" value={today?.checkin?.mood ?? '—'} color={Colors.indigoDark} />
        </View>

        {(patient?.age != null || patient?.weightKg != null || patient?.egfr != null) && (
          <>
            <Text style={styles.sectionTitle}>🩺 Clinical Dosing Profile</Text>
            <View style={styles.statsRow}>
              <MiniBox label="Age" value={patient?.age != null ? `${patient.age}y` : '—'} color={Colors.blueDark} />
              <MiniBox label="Weight" value={patient?.weightKg != null ? `${patient.weightKg}kg` : '—'} color={Colors.tealDark} />
              <MiniBox
                label="eGFR"
                value={patient?.egfr != null ? `${patient.egfr}` : '—'}
                color={patient?.egfr != null && patient.egfr < 45 ? Colors.criticalText : Colors.takenText}
              />
            </View>
          </>
        )}

        {/* Today's Medications — Caregiver Dose Override + Add OTC */}
        <View style={styles.sectionRow}>
          <Text style={styles.sectionTitle}>💊 Today's Medicines</Text>
          <TouchableOpacity style={styles.addOtcBtn} onPress={() => setOtcOpen(true)}>
            <Text style={styles.addOtcText}>+ Add OTC</Text>
          </TouchableOpacity>
        </View>
        {((meds as Array<{
          id: string; name: string; dosage: string; category?: string; nfcCode?: string;
          timeSlots?: Array<{ slot: string; time: string }>;
        }> | undefined) ?? []).length === 0 ? (
          <View style={styles.card}><Text style={styles.rowMeta}>No active medications yet.</Text></View>
        ) : (
          (meds as Array<{
            id: string; name: string; dosage: string; category?: string; nfcCode?: string; overrideReason?: string | null;
            timeSlots?: Array<{ slot: string; time: string }>;
          }>).map((m) => (
            <View key={m.id} style={styles.card}>
              <Text style={styles.rowTitle}>{m.name} — {m.dosage}</Text>
              <Text style={styles.rowMeta}>{m.category ?? 'Prescription'}</Text>
              {m.overrideReason ? (
                <Text style={styles.overrideNote}>⚕️ Doctor Override: {m.overrideReason}</Text>
              ) : null}
              <View style={styles.overrideRow}>
                {(m.timeSlots ?? []).map((s) => {
                  const key = `${m.id}:${s.slot}`;
                  const isTaken = takenToday.has(key);
                  const busy = overrideKey === key;
                  return (
                    <TouchableOpacity
                      key={s.slot}
                      style={[styles.overridePill, isTaken && styles.overridePillDone]}
                      disabled={isTaken || !!overrideKey}
                      onPress={() => handleCaregiverOverride(m.id, m.name, s.slot, m.nfcCode)}
                    >
                      <Text style={[styles.overrideText, isTaken && styles.overrideTextDone]}>
                        {busy ? '…' : isTaken ? `✓ ${s.slot} Taken` : `✓ Override ${s.slot} (${s.time})`}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          ))
        )}

        {/* Known Drug Allergies */}
        <AllergiesSection patientUsername={username} />

        {/* Alert History with Resolution Notes & Feedback */}
        <Text style={styles.sectionTitle}>🔔 Alert History & Feedback</Text>
        {((data?.alerts as Array<{
          id: string; title: string; severity: string; createdAt: string;
          resolvedAt?: string | null; caregiverAction?: string | null; feedbackLabel?: FeedbackLabel | null;
        }>) ?? []).length === 0 ? (
          <View style={styles.card}><Text style={styles.rowMeta}>No alerts recorded for this patient.</Text></View>
        ) : (
          (data.alerts as Array<{
            id: string; title: string; severity: string; createdAt: string;
            resolvedAt?: string | null; caregiverAction?: string | null; feedbackLabel?: FeedbackLabel | null;
          }>).slice(0, 12).map((a) => (
            <View key={a.id} style={styles.card}>
              <View style={styles.rowTop}>
                <Text style={styles.rowTitle} numberOfLines={2}>{a.title}</Text>
                <Text style={styles.sevTag}>{a.severity}</Text>
              </View>
              <Text style={styles.rowMeta}>
                {new Date(a.createdAt).toLocaleString()} • {a.resolvedAt ? 'Resolved' : 'Open'}
              </Text>
              {a.caregiverAction && <Text style={styles.noteLine}>Note: {a.caregiverAction}</Text>}
              {a.resolvedAt && (
                a.feedbackLabel ? (
                  <View style={styles.fbBadge}><Text style={styles.fbBadgeText}>{FEEDBACK_TEXT[a.feedbackLabel]}</Text></View>
                ) : (
                  <View style={styles.quickFbRow}>
                    {(['acted', 'not_acted', 'not_relevant'] as const).map((lbl) => (
                      <TouchableOpacity
                        key={lbl}
                        style={styles.quickFbBtn}
                        disabled={feedbackMutation.isPending}
                        onPress={() => { void handleQuickFeedback(a.id, lbl); }}
                      >
                        <Text style={styles.quickFbText}>{FEEDBACK_TEXT[lbl]}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )
              )}
            </View>
          ))
        )}

        {/* Follow-up Appointments & Document Vault */}
        <RecordsSection patientUsername={username} />

        {/* Chronological Event Timeline */}
        <Text style={styles.sectionTitle}>🕒 Patient Event Timeline</Text>
        <View style={styles.card}>
          {((data?.timeline as Array<{ id: string; eventType: string; actorRole?: string; createdAt: string }>) ?? []).length === 0 ? (
            <Text style={styles.rowMeta}>No events logged yet.</Text>
          ) : (
            (data.timeline as Array<{ id: string; eventType: string; actorRole?: string; createdAt: string }>).map((ev) => {
              const meta = CLINICAL_EVENT_LABELS[ev.eventType] ?? { emoji: '•', label: ev.eventType };
              return (
                <View key={ev.id} style={styles.timelineRow}>
                  <Text style={styles.timelineEmoji}>{meta.emoji}</Text>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.timelineLabel}>{meta.label}</Text>
                    <Text style={styles.rowMeta}>
                      {new Date(ev.createdAt).toLocaleString()}{ev.actorRole ? ` • ${ev.actorRole}` : ''}
                    </Text>
                  </View>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* Add OTC / Supplement Modal */}
      <Modal visible={otcOpen} transparent animationType="slide" onRequestClose={closeOtcModal}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>💊 Add OTC / Supplement</Text>
            <Text style={styles.modalSub}>For {patient?.name ?? username} (non-prescription daily reminder)</Text>
            <TextInput
              style={styles.input}
              placeholder="Name (e.g. Vitamin D3, Calcium)"
              placeholderTextColor={Colors.textLight}
              value={otcName}
              onChangeText={(t) => { setOtcName(t); clearOtcSafety(); setOtcResolvedIngredients([]); }}
            />
            <TextInput
              style={styles.input}
              placeholder="Dosage (e.g. 1000 IU, 1 tablet)"
              placeholderTextColor={Colors.textLight}
              value={otcDosage}
              onChangeText={(t) => { setOtcDosage(t); clearOtcSafety(); }}
            />
            <Text style={styles.slotPickLabel}>Daily Time Slot</Text>
            <View style={styles.slotPickRow}>
              {OTC_SLOTS.map((s) => {
                const active = otcSlot.slot === s.slot;
                return (
                  <TouchableOpacity
                    key={s.slot}
                    style={[styles.slotPickChip, active && styles.slotPickChipActive]}
                    onPress={() => { setOtcSlot(s); clearOtcSafety(); }}
                  >
                    <Text style={[styles.slotPickText, active && styles.slotPickTextActive]}>{s.slot}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {otcResolvedIngredients.length > 0 && (
              <Text style={styles.resolvedHint}>
                🧬 Active ingredients: {otcResolvedIngredients.join(', ')}
              </Text>
            )}
            {otcWarnings.length > 0 && (
              <View style={styles.safetyBox}>
                <Text style={styles.safetyTitle}>
                  {otcBlocked ? '🚫 Doctor Approval Required' : '⚠️ Safety Notice'}
                </Text>
                {otcWarnings.map((w, idx) => (
                  <Text key={idx} style={styles.safetyText}>
                    • [{w.severity}] {w.summary}
                  </Text>
                ))}
              </View>
            )}
            <View style={styles.modalBtnRow}>
              <TouchableOpacity style={styles.modalCancel} onPress={closeOtcModal}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalSave, (addMedMutation.isPending || checkInteractions.isPending || otcBlocked) && { opacity: 0.5 }]}
                disabled={addMedMutation.isPending || checkInteractions.isPending || otcBlocked}
                onPress={() => { void handleAddOtc(); }}
              >
                <Text style={styles.modalSaveText}>
                  {otcBlocked ? 'Blocked (Doctor Needed)' : addMedMutation.isPending ? 'Saving…' : 'Add Supplement'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function MiniBox({ label, value, color }: { label: string; value: string; color: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.miniBox}>
      <Text style={[styles.miniVal, { color }]}>{value}</Text>
      <Text style={styles.miniLbl}>{label}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, backgroundColor: Colors.card, borderBottomWidth: 1, borderBottomColor: Colors.border },
  backBtn: { paddingVertical: 6, paddingRight: Spacing.sm },
  backText: { color: Colors.indigoDark, fontWeight: '800', fontSize: FontSize.md },
  title: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.xs, color: Colors.textMuted },
  content: { padding: Spacing.lg, paddingBottom: 48 },
  situationCard: { borderRadius: Radius.lg, padding: Spacing.lg, borderLeftWidth: 5, marginBottom: Spacing.md, ...Shadow.md },
  situationTop: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.md },
  situationEmoji: { fontSize: 32 },
  situationTitle: { fontSize: FontSize.md, fontWeight: '900' },
  situationBody: { fontSize: FontSize.sm, color: Colors.textMain, marginTop: 4 },
  goAlertsBtn: { marginTop: Spacing.md, borderRadius: Radius.full, paddingVertical: 10, alignItems: 'center' },
  goAlertsText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
  reportBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 11, alignItems: 'center', marginBottom: Spacing.md, ...Shadow.sm },
  reportBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.sm, marginBottom: Spacing.sm },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain, marginTop: Spacing.sm, marginBottom: Spacing.sm },
  addOtcBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.full, paddingHorizontal: 14, paddingVertical: 7 },
  addOtcText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
  overrideRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.sm },
  overridePill: { backgroundColor: Colors.tealLight, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 7 },
  overridePillDone: { backgroundColor: Colors.takenBg },
  overrideText: { color: Colors.tealDark, fontSize: 12, fontWeight: '800' },
  overrideTextDone: { color: Colors.takenText },
  statsRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.md },
  miniBox: { flex: 1, backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.sm, alignItems: 'center', ...Shadow.sm },
  miniVal: { fontSize: FontSize.lg, fontWeight: '900' },
  miniLbl: { fontSize: 10, color: Colors.textMuted, marginTop: 2 },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.sm, ...Shadow.sm },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: Spacing.sm },
  rowTitle: { flex: 1, fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  sevTag: { fontSize: 10, fontWeight: '800', color: Colors.indigoDark },
  rowMeta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  noteLine: { fontSize: FontSize.xs, color: Colors.textMuted, fontStyle: 'italic', marginTop: 4 },
  fbBadge: { alignSelf: 'flex-start', backgroundColor: Colors.subtle, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 3, marginTop: 6 },
  fbBadgeText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMain },
  quickFbRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.sm },
  quickFbBtn: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 4, backgroundColor: Colors.subtle },
  quickFbText: { fontSize: 11, fontWeight: '700', color: Colors.textMain },
  timelineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, paddingVertical: Spacing.xs, borderBottomWidth: 1, borderBottomColor: Colors.border },
  timelineEmoji: { fontSize: 18, marginTop: 1 },
  timelineLabel: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: Colors.card, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, padding: Spacing.lg, paddingBottom: Spacing.xxl },
  modalTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  modalSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2, marginBottom: Spacing.md },
  input: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 11, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.sm },
  slotPickLabel: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted, marginBottom: Spacing.xs },
  slotPickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.md },
  slotPickChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6 },
  slotPickChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  slotPickText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted },
  slotPickTextActive: { color: Colors.white },
  modalBtnRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs },
  modalCancel: { flex: 1, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', backgroundColor: Colors.subtle },
  modalCancelText: { fontWeight: '700', color: Colors.textMuted },
  modalSave: { flex: 1, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', backgroundColor: Colors.teal },
  modalSaveText: { fontWeight: '800', color: Colors.white },
  safetyBox: { backgroundColor: Colors.missedBg, borderWidth: 1.5, borderColor: Colors.missedBorder, borderRadius: Radius.md, padding: Spacing.sm, marginBottom: Spacing.sm },
  safetyTitle: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.missedText, marginBottom: 4 },
  safetyText: { fontSize: 11, color: Colors.textMain, marginTop: 2 },
  resolvedHint: { fontSize: 11, color: Colors.textMuted, fontWeight: '700', marginBottom: Spacing.xs },
  overrideNote: { fontSize: FontSize.xs, color: Colors.highText, fontWeight: '600', marginTop: 4 },
});
