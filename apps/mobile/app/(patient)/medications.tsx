import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, RefreshControl, ActivityIndicator, Alert, Modal, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Notifications from 'expo-notifications';
import { useAuthStore } from '../../src/store/auth.store';
import { useMedications, useConfirmIntake, useAdherence, useSnoozeDose, useSkipDose } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { useT } from '../../src/i18n';
import { speakMedicationReminder, speakText } from '../../src/utils/speech';
import SyncStatus from '../../src/components/SyncStatus';
import BottleScannerModal from '../../src/components/BottleScannerModal';
import { SideEffectSection } from '../../src/components/SideEffectModal';

interface MedSlot {
  slot: string;
  time: string;
}

interface MedCardItem {
  id: string;
  name: string;
  dosage: string;
  criticality: string;
  category: string;
  prescribedByDoctor?: string;
  mealRelation?: string;
  pillsRemaining?: number;
  nfcCode?: string;
  timeSlots: MedSlot[];
}

function CriticalityBadge({ level }: { level: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const map: Record<string, { bg: string; text: string }> = {
    critical: { bg: Colors.criticalBg, text: Colors.criticalText },
    high:     { bg: Colors.highBg,     text: Colors.highText },
    medium:   { bg: Colors.mediumBg,   text: Colors.mediumText },
    low:      { bg: Colors.lowBg,      text: Colors.lowText },
  };
  const s = map[level] ?? map.medium;
  return (
    <View style={[styles.badge, { backgroundColor: s.bg }]}>
      <Text style={[styles.badgeText, { color: s.text }]}>{level.toUpperCase()}</Text>
    </View>
  );
}

export default function PatientMedicationsScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user } = useAuthStore();
  const { t, lang } = useT();
  const pUsername = user?.patientUsername ?? '';
  const { data: meds, isLoading, refetch, isRefetching } = useMedications(pUsername);
  const { data: adherence, refetch: refetchAdh } = useAdherence(pUsername);
  const confirmMutation = useConfirmIntake();
  const snoozeMutation = useSnoozeDose();
  const skipMutation = useSkipDose();
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const [scanTarget, setScanTarget] = useState<{ med: MedCardItem; slot: MedSlot } | null>(null);
  const [skipTarget, setSkipTarget] = useState<{ med: MedCardItem; slot: MedSlot } | null>(null);
  const [skipReason, setSkipReason] = useState('');

  const SKIP_PRESETS = ['Eating late', 'Nausea / Upset stomach', 'Out of stock', 'Paused by doctor'] as const;

  const now = new Date();
  const deviceTodayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const todayStr = (adherence?.today as string | undefined) ?? deviceTodayStr;
  const todayLogs = ((adherence?.logs as Array<{ medicationId?: string; slot: string; date: string; status: string }> | undefined) ?? [])
    .filter((l) => l.date === todayStr && l.medicationId);
  const takenToday = new Set<string>(todayLogs.filter((l) => l.status === 'taken').map((l) => `${l.medicationId}:${l.slot}`));
  const skippedToday = new Set<string>(todayLogs.filter((l) => l.status === 'skipped').map((l) => `${l.medicationId}:${l.slot}`));

  const handleSnooze = async (med: MedCardItem, slot: MedSlot) => {
    try {
      await snoozeMutation.mutateAsync({ id: med.id, slot: slot.slot, minutes: 30 });
      void Notifications.scheduleNotificationAsync({
        content: {
          title: '⏰ Snoozed Medicine Reminder',
          body: `Time for ${med.name} (${med.dosage}) — ${slot.slot} dose`,
          sound: 'default',
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
          seconds: 30 * 60,
          channelId: 'reminders',
        },
      }).catch(() => undefined);
      Alert.alert('⏰ Snoozed 30 min', `${med.name} (${slot.slot}) reminder paused for 30 minutes.`);
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not snooze dose.';
      Alert.alert('Error', msg);
    }
  };

  const handleConfirmSkip = async () => {
    if (!skipTarget || skipReason.trim().length < 2) {
      Alert.alert('Reason required', 'Select or enter a short reason for skipping.');
      return;
    }
    try {
      await skipMutation.mutateAsync({ id: skipTarget.med.id, slot: skipTarget.slot.slot, reason: skipReason.trim() });
      setSkipTarget(null);
      setSkipReason('');
      Alert.alert('Recorded', 'Dose marked as skipped with your reason.');
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not record skip.';
      Alert.alert('Error', msg);
    }
  };

  const handleConfirm = async (
    medId: string,
    medName: string,
    slot: string,
    nfcTag: string,
    confirmationMethod: 'manual' | 'barcode' = 'manual',
  ) => {
    const key = `${medId}:${slot}`;
    setConfirmingKey(key);
    try {
      const result = await confirmMutation.mutateAsync({ id: medId, slot, nfcTag, confirmationMethod });
      speakText(lang === 'ml' ? `${medName} രേഖപ്പെടുത്തി.` : `${medName} recorded.`, lang);
      Alert.alert(
        result?.queued ? `⏳ ${t('doseSavedOfflineTitle')}` : `✅ ${t('doseConfirmedTitle')}`,
        result?.message ?? `${slot} dose recorded!`,
      );
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Failed to confirm dose.';
      Alert.alert('Error', msg);
    } finally {
      setConfirmingKey(null);
    }
  };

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
        <Text style={styles.title}>💊 {t('myMedications')}</Text>
        <Text style={styles.sub}>{pUsername}</Text>
      </View>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); void refetchAdh(); }} tintColor={Colors.teal} colors={[Colors.teal]} progressBackgroundColor={Colors.card} />}
        showsVerticalScrollIndicator={false}
      >
        <SyncStatus />
        {pUsername ? <SideEffectSection patientUsername={pUsername} /> : null}
        {!meds || meds.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>💊</Text>
            <Text style={styles.emptyTitle}>{t('noMedsYet')}</Text>
            <Text style={styles.emptySub}>{t('noMedsSub')}</Text>
          </View>
        ) : (
          (meds as MedCardItem[]).map((med) => {
            const nextUntaken =
              (med.timeSlots ?? []).find(
                (s) => !takenToday.has(`${med.id}:${s.slot}`) && !skippedToday.has(`${med.id}:${s.slot}`),
              ) ?? med.timeSlots?.[0];
            return (
              <View key={med.id} style={styles.medCard}>
                {/* Top row */}
                <View style={styles.medHeaderRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.medName}>{med.name}</Text>
                    <Text style={styles.medDose}>{med.dosage}  •  {med.category}</Text>
                  </View>
                  <CriticalityBadge level={med.criticality} />
                </View>

                {/* Info row */}
                <View style={styles.infoRow}>
                  <InfoChip emoji="🍽️" label={med.mealRelation ?? 'As directed'} />
                  <InfoChip emoji="💊" label={`${med.pillsRemaining ?? '—'} ${t('pillsLeft')}`} />
                  {med.prescribedByDoctor && <InfoChip emoji="👨‍⚕️" label={med.prescribedByDoctor} />}
                </View>

                {/* Voice + Bottle Scan bar */}
                {nextUntaken && (
                  <View style={styles.assistRow}>
                    <TouchableOpacity
                      style={styles.assistBtn}
                      onPress={() => speakMedicationReminder(med, nextUntaken, lang)}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('readAloud')} ${med.name}`}
                    >
                      <Text style={styles.assistText}>🔊 {t('readAloud')}</Text>
                    </TouchableOpacity>
                    {!takenToday.has(`${med.id}:${nextUntaken.slot}`) && !skippedToday.has(`${med.id}:${nextUntaken.slot}`) && (
                      <>
                        <TouchableOpacity
                          style={styles.assistBtn}
                          onPress={() => setScanTarget({ med, slot: nextUntaken })}
                          accessibilityRole="button"
                          accessibilityLabel={`${t('scanBottle')} ${med.name}`}
                        >
                          <Text style={styles.assistText}>📷 {t('scanBottle')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={[styles.assistSubtleBtn, snoozeMutation.isPending && { opacity: 0.6 }]}
                          disabled={snoozeMutation.isPending}
                          onPress={() => { void handleSnooze(med, nextUntaken); }}
                          accessibilityRole="button"
                          accessibilityLabel={`Snooze ${med.name} 30 minutes`}
                        >
                          <Text style={styles.assistSubtleText}>{snoozeMutation.isPending ? '…' : '⏰ 30m'}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={styles.assistSubtleBtn}
                          onPress={() => { setSkipReason(''); setSkipTarget({ med, slot: nextUntaken }); }}
                          accessibilityRole="button"
                          accessibilityLabel={`Skip ${med.name} with reason`}
                        >
                          <Text style={styles.assistSubtleText}>Skip</Text>
                        </TouchableOpacity>
                      </>
                    )}
                  </View>
                )}

                {/* Time slots */}
                <Text style={styles.slotLabel}>{t('dosageSchedule')}</Text>
                <View style={styles.slotsRow}>
                  {(med.timeSlots ?? []).map((slot) => {
                    const key = `${med.id}:${slot.slot}`;
                    const isTaken = takenToday.has(key);
                    const isSkipped = skippedToday.has(key);
                    const isConfirming = confirmingKey === key;
                    return (
                      <TouchableOpacity
                        key={slot.slot}
                        style={[
                          styles.slotBtn,
                          isTaken && styles.slotBtnTaken,
                          isSkipped && styles.slotBtnSkipped,
                          isConfirming && styles.slotBtnDisabled,
                        ]}
                        onPress={() => {
                          void handleConfirm(med.id, med.name, slot.slot, med.nfcCode ?? `NFC-${med.id.slice(0, 6)}`, 'manual');
                        }}
                        disabled={isTaken || !!confirmingKey}
                        accessibilityRole="button"
                        accessibilityLabel={isTaken ? `${slot.slot} dose of ${med.name} already taken` : `Confirm ${slot.slot} dose of ${med.name}`}
                      >
                        {isConfirming ? (
                          <ActivityIndicator size="small" color={Colors.white} />
                        ) : (
                          <>
                            <Text style={[styles.slotTime, isTaken && styles.slotTextTaken, isSkipped && styles.slotTextSkipped]}>{slot.time}</Text>
                            <Text style={[styles.slotName, isTaken && styles.slotTextTaken, isSkipped && styles.slotTextSkipped]}>{slot.slot}</Text>
                            <Text style={[styles.slotAction, isTaken && styles.slotTextTaken, isSkipped && styles.slotTextSkipped]}>
                              {isTaken ? `✓ ${t('taken')}` : isSkipped ? '⏭ Skipped' : `${t('tapToTake')} ✓`}
                            </Text>
                          </>
                        )}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>

      <BottleScannerModal
        visible={!!scanTarget}
        medName={scanTarget?.med.name}
        slot={scanTarget?.slot.slot}
        expectedCode={scanTarget?.med.nfcCode}
        onClose={() => setScanTarget(null)}
        onVerified={(code) => {
          const target = scanTarget;
          setScanTarget(null);
          if (target) {
            void handleConfirm(target.med.id, target.med.name, target.slot.slot, code, 'barcode');
          }
        }}
      />

      {/* Skip with Reason Modal */}
      <Modal visible={!!skipTarget} transparent animationType="slide" onRequestClose={() => setSkipTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>Skip {skipTarget?.med.name} ({skipTarget?.slot.slot})?</Text>
            <Text style={styles.modalSub}>Sharing a reason prevents false non-adherence alerts and keeps your doctor informed.</Text>
            <View style={styles.presetRow}>
              {SKIP_PRESETS.map((r) => (
                <TouchableOpacity
                  key={r}
                  style={[styles.presetChip, skipReason === r && styles.presetChipActive]}
                  onPress={() => setSkipReason(r)}
                >
                  <Text style={[styles.presetText, skipReason === r && styles.presetTextActive]}>{r}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={styles.skipInput}
              placeholder="Or type a custom reason..."
              placeholderTextColor={Colors.textLight}
              value={skipReason}
              onChangeText={setSkipReason}
              maxLength={200}
            />
            <View style={styles.modalBtnRow}>
              <TouchableOpacity style={styles.modalCancel} onPress={() => setSkipTarget(null)}>
                <Text style={styles.modalCancelText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.modalSave} onPress={() => { void handleConfirmSkip(); }} disabled={skipMutation.isPending}>
                <Text style={styles.modalSaveText}>{skipMutation.isPending ? 'Saving…' : 'Confirm Skip'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function InfoChip({ emoji, label }: { emoji: string; label: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.chip}>
      <Text style={styles.chipEmoji}>{emoji}</Text>
      <Text style={styles.chipText}>{label}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  header: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: 26, fontWeight: '900', color: Colors.textMain },
  sub: { fontSize: 15, color: Colors.textMuted },
  scroll: { flex: 1 },
  content: { padding: Spacing.lg, paddingBottom: 32 },
  medCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.md, ...Shadow.md },
  medHeaderRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: Spacing.sm },
  medName: { fontSize: 22, fontWeight: '900', color: Colors.textMain },
  medDose: { fontSize: 16, color: Colors.textMuted, marginTop: 2 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  badgeText: { fontSize: FontSize.xs, fontWeight: '800' },
  infoRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.sm },
  chip: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.subtle, borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 5 },
  chipEmoji: { fontSize: 14, marginRight: 4 },
  chipText: { fontSize: 14, color: Colors.textMuted, fontWeight: '600' },
  assistRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.md },
  assistBtn: {
    flex: 1, minWidth: 110, backgroundColor: Colors.tealLight, borderRadius: Radius.md, paddingVertical: 10, paddingHorizontal: 8,
    alignItems: 'center', justifyContent: 'center', minHeight: 44,
  },
  assistText: { color: Colors.tealDark, fontSize: 13, fontWeight: '800' },
  assistSubtleBtn: {
    backgroundColor: Colors.subtle, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md,
    paddingHorizontal: 12, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', minHeight: 44,
  },
  assistSubtleText: { color: Colors.textMain, fontSize: 13, fontWeight: '700' },
  slotLabel: { fontSize: 14, fontWeight: '800', color: Colors.textMuted, marginBottom: Spacing.sm },
  slotsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm },
  slotBtn: {
    backgroundColor: Colors.teal, borderRadius: Radius.md, padding: Spacing.md,
    alignItems: 'center', minWidth: 96, minHeight: 64, justifyContent: 'center', ...Shadow.sm,
  },
  slotBtnTaken: { backgroundColor: Colors.takenBg, borderWidth: 1.5, borderColor: Colors.takenBorder },
  slotTextTaken: { color: Colors.takenText },
  slotBtnSkipped: { backgroundColor: Colors.pendingBg, borderWidth: 1.5, borderColor: Colors.pendingBorder },
  slotTextSkipped: { color: Colors.pendingText },
  slotBtnDisabled: { opacity: 0.6 },
  slotTime: { fontSize: 13, color: 'rgba(255,255,255,0.9)', fontWeight: '700' },
  slotName: { fontSize: 16, color: Colors.white, fontWeight: '800', marginTop: 2 },
  slotAction: { fontSize: 13, color: 'rgba(255,255,255,0.9)', fontWeight: '700', marginTop: 2 },
  emptyCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.xxl, alignItems: 'center', ...Shadow.sm },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: 20, fontWeight: '800', color: Colors.textMain },
  emptySub: { fontSize: 16, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.sm },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: Colors.card, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, padding: Spacing.lg, paddingBottom: Spacing.xxl },
  modalTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  modalSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 4, marginBottom: Spacing.md },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.md },
  presetChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: Colors.subtle },
  presetChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  presetText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted },
  presetTextActive: { color: Colors.white },
  skipInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 11, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.md },
  modalBtnRow: { flexDirection: 'row', gap: Spacing.sm },
  modalCancel: { flex: 1, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', backgroundColor: Colors.subtle },
  modalCancelText: { fontWeight: '700', color: Colors.textMuted },
  modalSave: { flex: 1, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', backgroundColor: Colors.teal },
  modalSaveText: { fontWeight: '800', color: Colors.white },
});
