import React, { useMemo, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  RefreshControl, ActivityIndicator, Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuthStore } from '../../src/store/auth.store';
import { useAdherence, useMedications, useWellness, useConfirmIntake } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { useT } from '../../src/i18n';
import { speakMedicationReminder, speakText } from '../../src/utils/speech';
import { parseTime } from '../../src/notifications/push';
import SosButton from '../../src/components/SosButton';
import SyncStatus from '../../src/components/SyncStatus';
import BottleScannerModal from '../../src/components/BottleScannerModal';
import { PatientLinkCard } from '../../src/components/CareCircle';
import { ThemeTogglePill } from '../../src/components/ThemeToggle';
import { PatientSafeArrivalCard } from '../../src/components/SafeLocationCard';

interface MedSlot {
  slot: string;
  time: string;
}

interface MedItem {
  id: string;
  name: string;
  dosage: string;
  criticality: string;
  mealRelation?: string;
  nfcCode?: string;
  active: boolean;
  timeSlots?: MedSlot[];
}

export default function PatientHomeScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const { user } = useAuthStore();
  const { t, lang, toggleLang } = useT();
  const pUsername = user?.patientUsername ?? '';

  const { data: adherenceData, isLoading: loadAdh, refetch: refetchAdh } = useAdherence(pUsername);
  const { data: medsData, isLoading: loadMeds, refetch: refetchMeds } = useMedications(pUsername);
  const { data: wellnessData, refetch: refetchWell } = useWellness(pUsername);
  const confirmMutation = useConfirmIntake();

  const [taking, setTaking] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

  const refreshing = loadAdh || loadMeds;
  const refresh = async () => {
    await Promise.all([refetchAdh(), refetchMeds(), refetchWell()]);
  };

  const now = new Date();
  const deviceTodayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const todayStr = (adherenceData?.today as string | undefined) ?? deviceTodayStr;

  const handledToday = useMemo(() => {
    const logs = (adherenceData?.logs as Array<{ medicationId?: string; slot: string; date: string; status: string }> | undefined) ?? [];
    return new Set(
      logs
        .filter((l) => l.date === todayStr && (l.status === 'taken' || l.status === 'skipped') && l.medicationId)
        .map((l) => `${l.medicationId}:${l.slot}`),
    );
  }, [adherenceData?.logs, todayStr]);

  const activeMedsList = useMemo(
    () => ((medsData as MedItem[] | undefined) ?? []).filter((m) => m.active !== false),
    [medsData],
  );

  // Pick the next untaken and unskipped dose for today, ordered by scheduled clock time
  const nextDose = useMemo(() => {
    const pending: Array<{ med: MedItem; slot: MedSlot; mins: number }> = [];
    for (const med of activeMedsList) {
      for (const slot of med.timeSlots ?? []) {
        if (!handledToday.has(`${med.id}:${slot.slot}`)) {
          const parsed = parseTime(slot.time);
          const mins = parsed ? parsed.hour * 60 + parsed.minute : 9999;
          pending.push({ med, slot, mins });
        }
      }
    }
    pending.sort((a, b) => a.mins - b.mins);
    return pending[0] ?? null;
  }, [activeMedsList, handledToday]);

  const stats = adherenceData?.stats ?? {};
  const todayCheckedIn = wellnessData?.isCheckedInToday ?? false;

  const firstName = user?.name?.split(' ')[0] ?? 'Friend';
  const hour = now.getHours();
  const greeting = hour < 12 ? t('goodMorning') : hour < 17 ? t('goodAfternoon') : t('goodEvening');

  // Calm, senior-friendly status sentence (no alarming clinical risk badges)
  const calmStatus =
    activeMedsList.length === 0
      ? t('statusNoMeds')
      : nextDose
        ? t('statusMedsWaiting')
        : !todayCheckedIn
          ? t('statusCheckinPending')
          : t('statusAllCaughtUp');

  const confirmNextDose = async (method: 'manual' | 'barcode', tagCode?: string) => {
    if (!nextDose) return;
    setTaking(true);
    try {
      const code = tagCode ?? nextDose.med.nfcCode ?? `NFC-${nextDose.med.id.slice(0, 6)}`;
      const result = await confirmMutation.mutateAsync({
        id: nextDose.med.id,
        slot: nextDose.slot.slot,
        nfcTag: code,
        confirmationMethod: method,
      });
      const spoken = lang === 'ml'
        ? `${nextDose.med.name} രേഖപ്പെടുത്തി.`
        : `${nextDose.med.name} recorded. Well done.`;
      speakText(spoken, lang);
      Alert.alert(
        result?.queued ? `⏳ ${t('doseSavedOfflineTitle')}` : `✅ ${t('doseConfirmedTitle')}`,
        result?.message ?? `${nextDose.med.name} (${nextDose.slot.slot})`,
      );
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not record dose.';
      Alert.alert('Error', msg);
    } finally {
      setTaking(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={Colors.teal} colors={[Colors.teal]} progressBackgroundColor={Colors.card} />}
        showsVerticalScrollIndicator={false}
      >
        {/* Greeting + Language Switcher */}
        <View style={styles.greetingCard}>
          <View style={{ flex: 1 }}>
            <Text style={styles.greetingLabel}>{greeting},</Text>
            <Text style={styles.greetingName}>{firstName} 👋</Text>
            <Text style={styles.calmStatus}>{calmStatus}</Text>
          </View>
          <View style={{ alignItems: 'flex-end', gap: Spacing.xs }}>
            <TouchableOpacity
              style={styles.langPill}
              onPress={() => { void toggleLang(); }}
              accessibilityRole="button"
              accessibilityLabel="Switch language between English and Malayalam"
            >
              <Text style={styles.langPillText}>{lang === 'en' ? 'മലയാളം' : 'English'}</Text>
            </TouchableOpacity>
            <ThemeTogglePill onDarkSurface />
          </View>
        </View>

        <SyncStatus />

        {/* Next Medicine Card — One Primary >=64dp Action */}
        <Text style={styles.sectionTitle}>💊 {t('nextMedicine')}</Text>
        {loadMeds ? (
          <ActivityIndicator color={Colors.teal} size="large" style={{ marginVertical: Spacing.lg }} />
        ) : nextDose ? (
          <View style={styles.nextMedCard}>
            <View style={styles.nextMedTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.nextMedTime}>⏰ {nextDose.slot.time}  •  {nextDose.slot.slot}</Text>
                <Text style={styles.nextMedName}>{nextDose.med.name}</Text>
                <Text style={styles.nextMedDose}>
                  {nextDose.med.dosage}  •  {nextDose.med.mealRelation ?? 'As directed'}
                </Text>
              </View>
            </View>

            {/* Primary >=64dp Take Now button */}
            <TouchableOpacity
              style={[styles.takeNowBtn, taking && { opacity: 0.65 }]}
              onPress={() => { void confirmNextDose('manual'); }}
              disabled={taking}
              accessibilityRole="button"
              accessibilityLabel={`${t('takeNow')} ${nextDose.med.name}`}
            >
              {taking ? (
                <ActivityIndicator color={Colors.white} size="small" />
              ) : (
                <Text style={styles.takeNowText}>✓  {t('takeNow')}</Text>
              )}
            </TouchableOpacity>

            {/* Secondary accessible actions: Scan Bottle + Read Aloud */}
            <View style={styles.secondaryRow}>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => setScannerOpen(true)}
                disabled={taking}
                accessibilityRole="button"
                accessibilityLabel={t('scanBottle')}
              >
                <Text style={styles.secondaryBtnText}>📷  {t('scanBottle')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.secondaryBtn}
                onPress={() => speakMedicationReminder(nextDose.med, nextDose.slot, lang)}
                accessibilityRole="button"
                accessibilityLabel={t('readAloud')}
              >
                <Text style={styles.secondaryBtnText}>🔊  {t('readAloud')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : activeMedsList.length > 0 ? (
          <View style={styles.allDoneCard}>
            <Text style={styles.allDoneEmoji}>🎉</Text>
            <Text style={styles.allDoneTitle}>{t('allDosesTakenTitle')}</Text>
            <Text style={styles.allDoneSub}>{t('allDosesTakenSub')}</Text>
          </View>
        ) : (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyText}>💊 {t('noMedsYet')}</Text>
          </View>
        )}

        {/* Daily Wellness Check-in Card (tappable) */}
        <Text style={styles.sectionTitle}>💚 {t('dailyWellness')}</Text>
        <TouchableOpacity
          style={[styles.wellnessCard, { backgroundColor: todayCheckedIn ? Colors.takenBg : Colors.pendingBg }]}
          onPress={() => router.push('/(patient)/wellness' as never)}
          accessibilityRole="button"
        >
          <Text style={styles.wellnessEmoji}>{todayCheckedIn ? '✅' : '📝'}</Text>
          <View style={{ flex: 1, marginLeft: Spacing.md }}>
            <Text style={styles.wellnessTitle}>
              {todayCheckedIn ? t('checkinComplete') : t('checkinPending')}
            </Text>
            <Text style={styles.wellnessSub}>
              {todayCheckedIn
                ? `${wellnessData?.todayCheckin?.mood ?? '—'}  •  ${t('painLevel')}: ${wellnessData?.todayCheckin?.painLevel ?? 0}/10`
                : t('tapForWellness')}
            </Text>
          </View>
          <Text style={styles.chevron}>›</Text>
        </TouchableOpacity>

        {/* Quick Stats */}
        <Text style={styles.sectionTitle}>{t('todaySummary')}</Text>
        <View style={styles.statsRow}>
          <StatCard emoji="📊" label={t('adherence')} value={`${stats.adherenceRate ?? 100}%`} color={Colors.teal} />
          <StatCard emoji="💊" label={t('activeMeds')} value={String(activeMedsList.length)} color={Colors.indigo} />
          <StatCard emoji="🔥" label={t('streak')} value={`${stats.streakDays ?? 0}d`} color={Colors.blue} />
        </View>

        <PatientLinkCard />

        {/* Phase 23 — 1-Tap Non-Emergency Safe Arrival Check-In */}
        {pUsername ? <PatientSafeArrivalCard patientUsername={pUsername} /> : null}

        {/* SOS — visually distinct and well separated from Take Now */}
        <View style={styles.sosSpacer}>
          <SosButton />
        </View>
      </ScrollView>

      <BottleScannerModal
        visible={scannerOpen}
        medName={nextDose?.med.name}
        slot={nextDose?.slot.slot}
        expectedCode={nextDose?.med.nfcCode}
        onClose={() => setScannerOpen(false)}
        onVerified={(code) => {
          setScannerOpen(false);
          void confirmNextDose('barcode', code);
        }}
      />
    </SafeAreaView>
  );
}

function StatCard({ emoji, label, value, color }: { emoji: string; label: string; value: string; color: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.statCard}>
      <Text style={styles.statEmoji}>{emoji}</Text>
      <Text style={[styles.statValue, { color }]}>{value}</Text>
      <Text style={styles.statLabel}>{label}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  scroll: { flex: 1 },
  content: { padding: Spacing.lg, paddingBottom: 40 },
  greetingCard: {
    backgroundColor: Colors.teal, borderRadius: Radius.lg, padding: Spacing.lg,
    marginBottom: Spacing.md, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start',
    gap: Spacing.sm, ...Shadow.md,
  },
  greetingLabel: { fontSize: 18, color: 'rgba(255,255,255,0.88)', fontWeight: '600' },
  greetingName: { fontSize: 28, fontWeight: '900', color: Colors.white, marginVertical: 2 },
  calmStatus: { fontSize: 16, color: 'rgba(255,255,255,0.95)', marginTop: 4, lineHeight: 22 },
  langPill: {
    backgroundColor: 'rgba(255,255,255,0.22)', borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.65)',
    borderRadius: Radius.full, paddingHorizontal: 14, paddingVertical: 8,
  },
  langPillText: { color: Colors.white, fontSize: 14, fontWeight: '800' },
  sectionTitle: { fontSize: 20, fontWeight: '800', color: Colors.textMain, marginBottom: Spacing.sm, marginTop: Spacing.sm },

  nextMedCard: {
    backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg,
    marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
  },
  nextMedTop: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: Spacing.md },
  nextMedTime: { fontSize: 15, fontWeight: '700', color: Colors.tealDark, marginBottom: 4 },
  nextMedName: { fontSize: 24, fontWeight: '800', color: Colors.textMain },
  nextMedDose: { fontSize: 17, color: Colors.textMuted, marginTop: 4 },
  takeNowBtn: {
    backgroundColor: Colors.teal, borderRadius: Radius.md, minHeight: 64,
    alignItems: 'center', justifyContent: 'center', paddingVertical: 16,
  },
  takeNowText: { color: Colors.white, fontSize: 20, fontWeight: '800', letterSpacing: 0.2 },
  secondaryRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
  secondaryBtn: {
    flex: 1, backgroundColor: Colors.subtle, borderRadius: Radius.md, minHeight: 48,
    borderWidth: 1, borderColor: Colors.border,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 12,
  },
  secondaryBtnText: { color: Colors.textMain, fontSize: 15, fontWeight: '700' },

  allDoneCard: {
    backgroundColor: Colors.takenBg, borderRadius: Radius.lg, padding: Spacing.lg,
    alignItems: 'center', marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.takenBorder,
  },
  allDoneEmoji: { fontSize: 38 },
  allDoneTitle: { fontSize: 20, fontWeight: '800', color: Colors.takenText, marginTop: 6, textAlign: 'center' },
  allDoneSub: { fontSize: 15, color: Colors.textMuted, marginTop: 4, textAlign: 'center' },

  wellnessCard: {
    flexDirection: 'row', alignItems: 'center', borderRadius: Radius.lg,
    borderWidth: 1, borderColor: Colors.border,
    padding: Spacing.lg, marginBottom: Spacing.md, minHeight: 76,
  },
  wellnessEmoji: { fontSize: 34 },
  wellnessTitle: { fontSize: 18, fontWeight: '700', color: Colors.textMain },
  wellnessSub: { fontSize: 15, color: Colors.textMuted, marginTop: 4 },
  chevron: { fontSize: 26, color: Colors.textMuted, fontWeight: '600', marginLeft: Spacing.sm },

  statsRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
  statCard: {
    flex: 1, backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.md,
    alignItems: 'center', borderWidth: 1, borderColor: Colors.border, ...Shadow.sm,
  },
  statEmoji: { fontSize: 24, marginBottom: 4 },
  statValue: { fontSize: FontSize.xl, fontWeight: '900' },
  statLabel: { fontSize: 13, fontWeight: '700', color: Colors.textMuted, textAlign: 'center' },

  emptyCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.xl, alignItems: 'center', marginBottom: Spacing.md },
  emptyText: { color: Colors.textMuted, fontSize: 18, fontWeight: '600' },
  sosSpacer: { marginTop: Spacing.lg },
});
