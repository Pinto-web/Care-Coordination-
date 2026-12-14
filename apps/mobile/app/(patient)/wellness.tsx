import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity,
  TextInput, Alert, ActivityIndicator
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../../src/store/auth.store';
import { useWellness, useSubmitWellness } from '../../src/api/hooks';
import { extractApiError } from '../../src/utils/errors';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { useT } from '../../src/i18n';

const MOODS = ['Great', 'Good', 'Fair', 'Poor'] as const;
const SLEEP = ['Good', 'Fair', 'Poor'] as const;
const APPETITE = ['Normal', 'Low', 'Poor'] as const;
const SYMPTOM_OPTIONS = [
  'Headache', 'Dizziness', 'Nausea', 'Fatigue', 'Shortness of breath',
  'Chest pain', 'Joint pain', 'Back pain', 'Swelling', 'Fever',
];

type Mood = typeof MOODS[number];
type Sleep = typeof SLEEP[number];
type Appetite = typeof APPETITE[number];

export default function WellnessScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user } = useAuthStore();
  const { t } = useT();
  const pUsername = user?.patientUsername ?? '';
  const { data: wellnessData, refetch } = useWellness(pUsername);
  const submitMutation = useSubmitWellness();

  const [mood, setMood] = useState<Mood>('Good');
  const [painLevel, setPainLevel] = useState(0);
  const [sleepQuality, setSleepQuality] = useState<Sleep>('Good');
  const [appetite, setAppetite] = useState<Appetite>('Normal');
  const [selectedSymptoms, setSelectedSymptoms] = useState<string[]>([]);
  const [notes, setNotes] = useState('');
  const [bpSystolic, setBpSystolic] = useState('');
  const [bpDiastolic, setBpDiastolic] = useState('');
  const [bloodGlucose, setBloodGlucose] = useState('');
  const [spo2, setSpo2] = useState('');
  const [heartRate, setHeartRate] = useState('');
  const hydratedRef = useRef<string | null>(null);

  // Hydrate form from today's saved check-in so updating an existing check-in preserves previous values
  useEffect(() => {
    const tc = wellnessData?.todayCheckin;
    if (!tc) return;
    const key = `${tc.id ?? ''}:${tc.updatedAt ?? tc.checkinTime ?? ''}`;
    if (hydratedRef.current === key) return;
    hydratedRef.current = key;
    if (MOODS.includes(tc.mood as Mood)) setMood(tc.mood as Mood);
    if (typeof tc.painLevel === 'number') setPainLevel(tc.painLevel);
    if (SLEEP.includes(tc.sleepQuality as Sleep)) setSleepQuality(tc.sleepQuality as Sleep);
    if (APPETITE.includes(tc.appetite as Appetite)) setAppetite(tc.appetite as Appetite);
    if (Array.isArray(tc.symptoms)) setSelectedSymptoms(tc.symptoms);
    if (typeof tc.notes === 'string') setNotes(tc.notes);
    setBpSystolic(tc.bpSystolic != null ? String(tc.bpSystolic) : '');
    setBpDiastolic(tc.bpDiastolic != null ? String(tc.bpDiastolic) : '');
    setBloodGlucose(tc.bloodGlucose != null ? String(tc.bloodGlucose) : '');
    setSpo2(tc.spo2 != null ? String(tc.spo2) : '');
    setHeartRate(tc.heartRate != null ? String(tc.heartRate) : '');
  }, [wellnessData?.todayCheckin]);

  const toggleSymptom = (s: string) =>
    setSelectedSymptoms(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s]);

  const parseBoundedInt = (label: string, raw: string, min: number, max: number): { value?: number; error?: string } => {
    const trimmed = raw.trim();
    if (!trimmed) return { value: undefined };
    if (!/^\d+(\.\d+)?$/.test(trimmed)) return { error: `${label} must be a whole number (${min}–${max}).` };
    const n = Math.round(Number(trimmed));
    if (n < min || n > max) return { error: `${label} must be between ${min} and ${max}.` };
    return { value: n };
  };

  const handleSubmit = async () => {
    const sys = parseBoundedInt('Systolic BP', bpSystolic, 50, 260);
    const dia = parseBoundedInt('Diastolic BP', bpDiastolic, 30, 160);
    const glu = parseBoundedInt('Blood Glucose', bloodGlucose, 20, 600);
    const ox = parseBoundedInt('SpO₂', spo2, 50, 100);
    const hr = parseBoundedInt('Heart Rate', heartRate, 25, 220);
    const firstErr = sys.error || dia.error || glu.error || ox.error || hr.error;
    if (firstErr) {
      Alert.alert('Invalid Vital Reading', firstErr);
      return;
    }

    try {
      const result = await submitMutation.mutateAsync({
        patientUsername: pUsername, mood, painLevel, sleepQuality,
        appetite, symptoms: selectedSymptoms, notes,
        bpSystolic: sys.value,
        bpDiastolic: dia.value,
        bloodGlucose: glu.value,
        spo2: ox.value,
        heartRate: hr.value,
      });
      Alert.alert(result?.queued ? '⏳ Saved offline' : '✅ Check-in Recorded', result?.queued ? result.message : 'Your wellness check-in has been saved!');
      refetch();
    } catch (err) {
      Alert.alert('Error', extractApiError(err, 'Failed to submit wellness check-in. Please try again.'));
    }
  };

  const checkedIn = wellnessData?.isCheckedInToday;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.header}>
        <Text style={styles.title}>💚 {t('dailyWellness')}</Text>
        <Text style={styles.sub}>{t('wellnessSub')}</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>

        {/* Already checked in banner */}
        {checkedIn && (
          <View style={styles.checkedBanner}>
            <Text style={styles.checkedText}>✅ {t('checkinDoneBanner')}</Text>
            <Text style={styles.checkedSub}>
              {wellnessData?.todayCheckin?.mood}  •  {t('painLevel')}: {wellnessData?.todayCheckin?.painLevel}/10
            </Text>
          </View>
        )}

        {/* Mood */}
        <Text style={styles.sectionLabel}>{t('howFeeling')} *</Text>
        <View style={styles.optionRow}>
          {MOODS.map(m => (
            <TouchableOpacity
              key={m} style={[styles.optionChip, mood === m && styles.optionChipActive]}
              onPress={() => setMood(m)} accessibilityRole="radio" accessibilityState={{ selected: mood === m }}
            >
              <Text style={styles.optionEmoji}>
                {m === 'Great' ? '😄' : m === 'Good' ? '🙂' : m === 'Fair' ? '😐' : '😟'}
              </Text>
              <Text style={[styles.optionLabel, mood === m && styles.optionLabelActive]}>{m}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Pain Level */}
        <Text style={styles.sectionLabel}>{t('painLevel')}: <Text style={styles.painValue}>{painLevel}/10</Text></Text>
        <View style={styles.painRow}>
          {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => (
            <TouchableOpacity
              key={n} style={[styles.painBtn, painLevel === n && styles.painBtnActive, n >= 7 && styles.painBtnHigh]}
              onPress={() => setPainLevel(n)} accessibilityRole="radio" accessibilityLabel={`Pain level ${n}`}
            >
              <Text style={[styles.painBtnText, painLevel === n && styles.painBtnTextActive]}>{n}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Sleep */}
        <Text style={styles.sectionLabel}>{t('sleepQuality')}</Text>
        <View style={styles.optionRow}>
          {SLEEP.map(s => (
            <TouchableOpacity key={s} style={[styles.optionChip, sleepQuality === s && styles.optionChipActive]} onPress={() => setSleepQuality(s)}>
              <Text style={[styles.optionLabel, sleepQuality === s && styles.optionLabelActive]}>{s}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Appetite */}
        <Text style={styles.sectionLabel}>{t('appetite')}</Text>
        <View style={styles.optionRow}>
          {APPETITE.map(a => (
            <TouchableOpacity key={a} style={[styles.optionChip, appetite === a && styles.optionChipActive]} onPress={() => setAppetite(a)}>
              <Text style={[styles.optionLabel, appetite === a && styles.optionLabelActive]}>{a}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Symptoms */}
        <Text style={styles.sectionLabel}>{t('symptoms')}</Text>
        <View style={styles.symptomGrid}>
          {SYMPTOM_OPTIONS.map(s => (
            <TouchableOpacity
              key={s} style={[styles.symptomChip, selectedSymptoms.includes(s) && styles.symptomChipActive]}
              onPress={() => toggleSymptom(s)} accessibilityRole="checkbox"
              accessibilityState={{ checked: selectedSymptoms.includes(s) }}
            >
              <Text style={[styles.symptomText, selectedSymptoms.includes(s) && styles.symptomTextActive]}>{s}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Vitals (Optional) */}
        <Text style={styles.sectionLabel}>🩺 Daily Vitals (Optional)</Text>
        <View style={styles.vitalsCard}>
          <View style={styles.vitalsRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.vitalLbl}>BP Systolic</Text>
              <TextInput
                style={styles.vitalInput}
                keyboardType="numeric"
                placeholder="120"
                placeholderTextColor={Colors.textLight}
                value={bpSystolic}
                onChangeText={setBpSystolic}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.vitalLbl}>BP Diastolic</Text>
              <TextInput
                style={styles.vitalInput}
                keyboardType="numeric"
                placeholder="80"
                placeholderTextColor={Colors.textLight}
                value={bpDiastolic}
                onChangeText={setBpDiastolic}
              />
            </View>
          </View>
          <View style={styles.vitalsRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.vitalLbl}>Glucose (mg/dL)</Text>
              <TextInput
                style={styles.vitalInput}
                keyboardType="numeric"
                placeholder="110"
                placeholderTextColor={Colors.textLight}
                value={bloodGlucose}
                onChangeText={setBloodGlucose}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.vitalLbl}>SpO₂ (%)</Text>
              <TextInput
                style={styles.vitalInput}
                keyboardType="numeric"
                placeholder="98"
                placeholderTextColor={Colors.textLight}
                value={spo2}
                onChangeText={setSpo2}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.vitalLbl}>HR (bpm)</Text>
              <TextInput
                style={styles.vitalInput}
                keyboardType="numeric"
                placeholder="72"
                placeholderTextColor={Colors.textLight}
                value={heartRate}
                onChangeText={setHeartRate}
              />
            </View>
          </View>
        </View>

        {/* Notes */}
        <Text style={styles.sectionLabel}>{t('additionalNotes')}</Text>
        <TextInput
          style={styles.notesInput} multiline numberOfLines={3}
          placeholder={t('notesPlaceholder')}
          placeholderTextColor={Colors.textLight}
          value={notes} onChangeText={setNotes}
        />

        {/* Submit */}
        <TouchableOpacity
          style={[styles.submitBtn, submitMutation.isPending && styles.submitBtnDisabled]}
          onPress={handleSubmit} disabled={submitMutation.isPending}
          accessibilityRole="button" accessibilityLabel="Submit wellness check-in"
        >
          {submitMutation.isPending
            ? <ActivityIndicator color={Colors.white} />
            : <Text style={styles.submitText}>{checkedIn ? `🔄 ${t('updateCheckin')}` : `✅ ${t('submitCheckin')}`}</Text>
          }
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  header: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  content: { padding: Spacing.lg, paddingBottom: 40 },
  checkedBanner: { backgroundColor: Colors.takenBg, borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.lg, borderLeftWidth: 4, borderLeftColor: Colors.takenText },
  checkedText: { fontSize: FontSize.md, fontWeight: '700', color: Colors.takenText },
  checkedSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 4 },
  sectionLabel: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted, marginBottom: Spacing.sm, marginTop: Spacing.md },
  painValue: { color: Colors.teal, fontSize: FontSize.md },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.sm },
  optionChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, alignItems: 'center' },
  optionChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  optionEmoji: { fontSize: 20, marginBottom: 2 },
  optionLabel: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '600' },
  optionLabelActive: { color: Colors.white },
  painRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: Spacing.sm },
  painBtn: { width: 36, height: 36, borderRadius: 18, borderWidth: 1.5, borderColor: Colors.border, alignItems: 'center', justifyContent: 'center' },
  painBtnActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  painBtnHigh: { borderColor: Colors.missedText },
  painBtnText: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted },
  painBtnTextActive: { color: Colors.white },
  symptomGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.sm },
  symptomChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 6, backgroundColor: Colors.subtle },
  symptomChipActive: { backgroundColor: Colors.missedBg, borderColor: Colors.missedText },
  symptomText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '600' },
  symptomTextActive: { color: Colors.missedText },
  vitalsCard: { backgroundColor: Colors.card, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md, padding: Spacing.md, gap: Spacing.sm, marginBottom: Spacing.sm },
  vitalsRow: { flexDirection: 'row', gap: Spacing.sm },
  vitalLbl: { fontSize: 11, fontWeight: '700', color: Colors.textMuted, marginBottom: 4 },
  vitalInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.sm, paddingHorizontal: Spacing.sm, paddingVertical: 8, fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.subtle, textAlign: 'center' },
  notesInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, padding: Spacing.md, fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.subtle, minHeight: 80, textAlignVertical: 'top' },
  submitBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center', marginTop: Spacing.lg, ...Shadow.md },
  submitBtnDisabled: { opacity: 0.6 },
  submitText: { color: Colors.white, fontSize: FontSize.md, fontWeight: '800' },
});
