import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput,
  RefreshControl, ActivityIndicator, Alert, Share,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { usePatientDossier, useAddClinicalNote, useFetchClinicalReport, useUpdateClinicalProfile } from '../../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../../src/theme';
import { RecordsSection } from '../../../src/components/RecordsSection';
import { AllergiesSection } from '../../../src/components/AllergiesSection';
import { VitalsTrendsCard } from '../../../src/components/VitalsTrendsCard';
import { VisitSummaryButton } from '../../../src/components/VisitSummaryButton';
import { MedicalIdCard } from '../../../src/components/MedicalIdCard';
import { CLINICAL_EVENT_LABELS } from '../../../src/utils/eventLabels';
import { extractApiError } from '../../../src/utils/errors';

const NOTE_CATEGORIES = ['General', 'Medication', 'Risk Review', 'Follow-up'] as const;

export default function DoctorPatientDossierScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const params = useLocalSearchParams<{ patientUsername?: string }>();
  const username = params.patientUsername ? decodeURIComponent(params.patientUsername) : '';

  const { data: dossier, isLoading, refetch, isRefetching } = usePatientDossier(username);
  const addNoteMutation = useAddClinicalNote();
  const reportMutation = useFetchClinicalReport();
  const updateProfileMutation = useUpdateClinicalProfile();

  const [editingProfile, setEditingProfile] = useState(false);
  const [ageInput, setAgeInput] = useState('');
  const [weightInput, setWeightInput] = useState('');
  const [egfrInput, setEgfrInput] = useState('');

  const openProfileEditor = () => {
    setAgeInput(dossier?.patient?.age != null ? String(dossier.patient.age) : '');
    setWeightInput(dossier?.patient?.weightKg != null ? String(dossier.patient.weightKg) : '');
    setEgfrInput(dossier?.patient?.egfr != null ? String(dossier.patient.egfr) : '');
    setEditingProfile(true);
  };

  const handleSaveClinicalProfile = async () => {
    const parseNum = (s: string) => {
      const t = s.trim();
      if (!t) return null;
      const n = Number(t);
      return Number.isFinite(n) ? n : NaN;
    };
    const age = parseNum(ageInput);
    const weightKg = parseNum(weightInput);
    const egfr = parseNum(egfrInput);
    if (Number.isNaN(age) || Number.isNaN(weightKg) || Number.isNaN(egfr)) {
      Alert.alert('Invalid number', 'Enter valid numeric values for age, weight (kg), and eGFR.');
      return;
    }
    if (age != null && (age < 1 || age > 125)) {
      Alert.alert('Invalid Age', 'Age must be between 1 and 125 years.');
      return;
    }
    if (weightKg != null && (weightKg < 20 || weightKg > 300)) {
      Alert.alert('Invalid Weight', 'Weight must be between 20 and 300 kg.');
      return;
    }
    if (egfr != null && (egfr < 1 || egfr > 180)) {
      Alert.alert('Invalid eGFR', 'eGFR must be between 1 and 180 mL/min.');
      return;
    }
    try {
      await updateProfileMutation.mutateAsync({
        patientUsername: username,
        age: age != null ? Math.round(age) : null,
        weightKg,
        egfr,
      });
      setEditingProfile(false);
      Alert.alert('✅ Profile Updated', 'Age, weight, and eGFR guardrails are now active for prescribing.');
    } catch (err: unknown) {
      Alert.alert('Error', extractApiError(err, 'Could not save clinical profile.'));
    }
  };

  const handleExportReport = async () => {
    try {
      const report = await reportMutation.mutateAsync(username);
      await Share.share({
        title: `MedCare 30-Day Clinical Summary — ${username}`,
        message: report.summaryText,
      });
    } catch {
      Alert.alert('Error', 'Could not generate clinical summary report.');
    }
  };

  const [category, setCategory] = useState<(typeof NOTE_CATEGORIES)[number]>('General');
  const [noteText, setNoteText] = useState('');

  const handleSaveNote = async () => {
    if (noteText.trim().length < 2) {
      Alert.alert('Note required', 'Enter a short clinical note before saving.');
      return;
    }
    try {
      await addNoteMutation.mutateAsync({ patientUsername: username, category, note: noteText.trim() });
      setNoteText('');
      Alert.alert('✅ Note Saved', 'Clinical note recorded in the patient dossier.');
    } catch {
      Alert.alert('Error', 'Could not save clinical note.');
    }
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.center}><ActivityIndicator size="large" color={Colors.blue} /></View>
      </SafeAreaView>
    );
  }

  const patient = dossier?.patient;
  const risk = dossier?.riskAssessment;
  const adherence = dossier?.adherence;
  const riskLevel = risk?.riskLevel ?? 'LOW';
  const riskPalette = ({
    CRITICAL: { bg: Colors.criticalBg, text: Colors.criticalText },
    HIGH: { bg: Colors.highBg, text: Colors.highText },
    MEDIUM: { bg: Colors.mediumBg, text: Colors.mediumText },
    LOW: { bg: Colors.lowBg, text: Colors.lowText },
  } as Record<string, { bg: string; text: string }>)[riskLevel] ?? { bg: Colors.lowBg, text: Colors.lowText };

  return (
    <SafeAreaView style={styles.safe}>
      {/* Top Bar */}
      <View style={styles.topBar}>
        <TouchableOpacity onPress={() => router.back()} style={styles.backBtn} accessibilityRole="button" accessibilityLabel="Back to My Patients">
          <Text style={styles.backText}>← Back</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>{patient?.name ?? username}</Text>
          <Text style={styles.sub}>@{patient?.patientUsername ?? username} • Clinical Dossier</Text>
        </View>
        <View style={[styles.riskPill, { backgroundColor: riskPalette.bg }]}>
          <Text style={[styles.riskPillText, { color: riskPalette.text }]}>{riskLevel}</Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.blue} colors={[Colors.blue]} progressBackgroundColor={Colors.card} />}
        showsVerticalScrollIndicator={false}
      >
        {/* Adherence 7d / 30d + Risk Score */}
        <TouchableOpacity
          style={styles.reportBtn}
          disabled={reportMutation.isPending}
          onPress={() => { void handleExportReport(); }}
          accessibilityRole="button"
          accessibilityLabel="Export 30-day clinical visit summary"
        >
          <Text style={styles.reportBtnText}>
            {reportMutation.isPending ? 'Generating Report…' : '📄 Export 30-Day Clinical Visit Report'}
          </Text>
        </TouchableOpacity>

        <View style={styles.statsRow}>
          <StatBox label="7-Day Adh." value={`${adherence?.rate7Days ?? 100}%`} color={Colors.blue} />
          <StatBox label="30-Day Adh." value={`${adherence?.rate30Days ?? 100}%`} color={Colors.teal} />
          <StatBox label="Risk Score" value={String(risk?.riskScore ?? 12)} color={riskPalette.text} />
        </View>

        {/* Printable / Shareable Visit Summary Sheet, Emergency Medical ID + Vitals Trends (Phase 20–22) */}
        {username ? <VisitSummaryButton patientUsername={username} /> : null}
        {username ? <MedicalIdCard patientUsername={username} editable /> : null}
        {username ? <VitalsTrendsCard patientUsername={username} /> : null}

        {/* 7-Day Trend Chart */}
        <Text style={styles.sectionTitle}>7-Day Adherence Trend</Text>
        <View style={styles.chartCard}>
          {((adherence?.last7Days as Array<{ date: string; dayName: string; rate: number; hasDoses: boolean }>) ?? []).map((day) => (
            <View key={day.date} style={styles.dayCol}>
              <Text style={styles.dayRate}>{day.hasDoses ? `${day.rate}%` : '—'}</Text>
              <View style={styles.dayBarBg}>
                <View style={[styles.dayBarFill, {
                  height: `${Math.max(day.rate, 3)}%`,
                  backgroundColor: day.rate >= 80 ? Colors.takenText : day.rate >= 60 ? Colors.pendingText : Colors.missedText,
                }]} />
              </View>
              <Text style={styles.dayName}>{day.dayName}</Text>
            </View>
          ))}
        </View>

        {/* Risk Summary */}
        {risk && (
          <View style={[styles.card, { borderLeftWidth: 4, borderLeftColor: riskPalette.text }]}>
            <Text style={styles.cardHeading}>⚠️ Current Risk Assessment ({riskLevel})</Text>
            <Text style={styles.bodyText}>{risk.recommendation}</Text>
            {((risk.riskFactors as string[] | null) ?? []).map((f, idx) => (
              <Text key={idx} style={styles.factorItem}>• {f}</Text>
            ))}
          </View>
        )}

        {/* Conditions */}
        {((dossier?.diseases as Array<{ id: string; diseaseName: string; severity: string; notes?: string }>) ?? []).length > 0 && (
          <>
            <Text style={styles.sectionTitle}>Diagnosed Conditions</Text>
            <View style={styles.card}>
              {(dossier.diseases as Array<{ id: string; diseaseName: string; severity: string; notes?: string }>).map((d) => (
                <View key={d.id} style={styles.rowBorder}>
                  <Text style={styles.rowTitle}>{d.diseaseName}</Text>
                  <Text style={styles.rowMeta}>{d.severity}{d.notes ? ` • ${d.notes}` : ''}</Text>
                </View>
              ))}
            </View>
          </>
        )}

        {/* Known Drug Allergies */}
        <AllergiesSection patientUsername={username} />

        {/* Clinical Dosing & Renal Guardrails Profile (Age / Weight / eGFR) */}
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>🩺 Dosing & Renal Profile</Text>
          <TouchableOpacity
            style={styles.editProfileBtn}
            onPress={() => (editingProfile ? setEditingProfile(false) : openProfileEditor())}
          >
            <Text style={styles.editProfileText}>{editingProfile ? 'Cancel' : 'Edit'}</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.card}>
          {editingProfile ? (
            <>
              <View style={styles.profileInputRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowMeta}>Age (yrs)</Text>
                  <TextInput
                    style={styles.profileInput}
                    keyboardType="numeric"
                    placeholder="e.g. 74"
                    placeholderTextColor={Colors.textLight}
                    value={ageInput}
                    onChangeText={setAgeInput}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowMeta}>Weight (kg)</Text>
                  <TextInput
                    style={styles.profileInput}
                    keyboardType="decimal-pad"
                    placeholder="e.g. 64"
                    placeholderTextColor={Colors.textLight}
                    value={weightInput}
                    onChangeText={setWeightInput}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowMeta}>eGFR (mL/min)</Text>
                  <TextInput
                    style={styles.profileInput}
                    keyboardType="decimal-pad"
                    placeholder="e.g. 42"
                    placeholderTextColor={Colors.textLight}
                    value={egfrInput}
                    onChangeText={setEgfrInput}
                  />
                </View>
              </View>
              <TouchableOpacity
                style={[styles.saveBtn, { marginBottom: 0 }, updateProfileMutation.isPending && { opacity: 0.6 }]}
                disabled={updateProfileMutation.isPending}
                onPress={() => { void handleSaveClinicalProfile(); }}
              >
                <Text style={styles.saveBtnText}>
                  {updateProfileMutation.isPending ? 'Saving…' : 'Save Guardrail Profile'}
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <View style={styles.statsRow}>
              <StatBox label="Age" value={patient?.age != null ? `${patient.age}y` : '—'} color={Colors.blue} />
              <StatBox label="Weight" value={patient?.weightKg != null ? `${patient.weightKg}kg` : '—'} color={Colors.teal} />
              <StatBox
                label="eGFR"
                value={patient?.egfr != null ? `${patient.egfr}` : '—'}
                color={patient?.egfr != null && patient.egfr < 45 ? Colors.criticalText : Colors.takenText}
              />
            </View>
          )}
          <Text style={styles.rowMeta}>
            Used automatically for renal dose adjustments (Metformin, NSAIDs, Digoxin, Gabapentin) and geriatric ceilings.
          </Text>
        </View>

        {/* Clinical Notes Form + History */}
        <Text style={styles.sectionTitle}>📝 Clinical Notes</Text>
        <View style={styles.card}>
          <View style={styles.chipRow}>
            {NOTE_CATEGORIES.map((c) => (
              <TouchableOpacity
                key={c}
                style={[styles.catChip, category === c && styles.catChipActive]}
                onPress={() => setCategory(c)}
              >
                <Text style={[styles.catChipText, category === c && styles.catChipTextActive]}>{c}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <TextInput
            style={styles.noteInput}
            placeholder="Record clinical observation, dosage rationale, or follow-up plan..."
            placeholderTextColor={Colors.textLight}
            value={noteText}
            onChangeText={setNoteText}
            multiline
            numberOfLines={3}
          />
          <TouchableOpacity
            style={[styles.saveBtn, addNoteMutation.isPending && { opacity: 0.6 }]}
            onPress={() => { void handleSaveNote(); }}
            disabled={addNoteMutation.isPending}
            accessibilityRole="button"
            accessibilityLabel="Save clinical note"
          >
            {addNoteMutation.isPending
              ? <ActivityIndicator color={Colors.white} />
              : <Text style={styles.saveBtnText}>Save Clinical Note</Text>
            }
          </TouchableOpacity>

          {((dossier?.clinicalNotes as Array<{ id: string; category: string; note: string; doctorName: string; createdAt: string }>) ?? []).map((n) => (
            <View key={n.id} style={styles.noteItem}>
              <View style={styles.noteTop}>
                <Text style={styles.noteCat}>{n.category}</Text>
                <Text style={styles.rowMeta}>{new Date(n.createdAt).toLocaleDateString()}</Text>
              </View>
              <Text style={styles.bodyText}>{n.note}</Text>
              <Text style={styles.noteAuthor}>— Dr. {n.doctorName}</Text>
            </View>
          ))}
        </View>

        {/* Full Medication History */}
        <Text style={styles.sectionTitle}>💊 Medication History</Text>
        {((dossier?.medications as Array<{ id: string; name: string; dosage: string; criticality: string; active: boolean; pillsRemaining?: number; overrideReason?: string | null; timeSlots?: Array<{ slot: string }> }>) ?? []).length === 0 ? (
          <View style={styles.card}><Text style={styles.rowMeta}>No medications prescribed yet.</Text></View>
        ) : (
          (dossier.medications as Array<{ id: string; name: string; dosage: string; criticality: string; active: boolean; pillsRemaining?: number; overrideReason?: string | null; timeSlots?: Array<{ slot: string }> }>).map((m) => (
            <View key={m.id} style={[styles.card, !m.active && { opacity: 0.65 }]}>
              <View style={styles.noteTop}>
                <Text style={styles.rowTitle}>{m.name} ({m.dosage})</Text>
                <View style={[styles.statusBadge, { backgroundColor: m.active ? Colors.takenBg : Colors.subtle }]}>
                  <Text style={[styles.statusBadgeText, { color: m.active ? Colors.takenText : Colors.textMuted }]}>
                    {m.active ? 'ACTIVE' : 'STOPPED'}
                  </Text>
                </View>
              </View>
              <Text style={styles.rowMeta}>
                {m.criticality.toUpperCase()} • {m.pillsRemaining ?? 0} pills left • {(m.timeSlots ?? []).map((s) => s.slot).join(', ') || 'No slots'}
              </Text>
              {m.overrideReason ? (
                <Text style={styles.overrideNote}>⚕️ Clinical Override: {m.overrideReason}</Text>
              ) : null}
            </View>
          ))
        )}

        {/* Recent Wellness Check-ins & Vitals */}
        <Text style={styles.sectionTitle}>💚 Recent Wellness & Vitals</Text>
        {((dossier?.wellnessCheckins as Array<{ id: string; date: string; mood: string; painLevel: number; sleepQuality: string; symptoms?: string[]; bpSystolic?: number | null; bpDiastolic?: number | null; bloodGlucose?: number | null; spo2?: number | null; heartRate?: number | null }>) ?? []).length === 0 ? (
          <View style={styles.card}><Text style={styles.rowMeta}>No wellness check-ins recorded yet.</Text></View>
        ) : (
          (dossier.wellnessCheckins as Array<{ id: string; date: string; mood: string; painLevel: number; sleepQuality: string; symptoms?: string[]; bpSystolic?: number | null; bpDiastolic?: number | null; bloodGlucose?: number | null; spo2?: number | null; heartRate?: number | null }>).slice(0, 5).map((w) => {
            const vitalsParts = [
              w.bpSystolic != null ? `BP ${w.bpSystolic}/${w.bpDiastolic ?? '?'} mmHg` : null,
              w.bloodGlucose != null ? `Glucose ${w.bloodGlucose} mg/dL` : null,
              w.spo2 != null ? `SpO₂ ${w.spo2}%` : null,
              w.heartRate != null ? `HR ${w.heartRate} bpm` : null,
            ].filter(Boolean);
            return (
              <View key={w.id} style={styles.card}>
                <View style={styles.noteTop}>
                  <Text style={styles.rowTitle}>{w.date} — Mood: {w.mood}</Text>
                  <Text style={styles.rowMeta}>Pain {w.painLevel}/10 • Sleep {w.sleepQuality}</Text>
                </View>
                {vitalsParts.length > 0 && (
                  <Text style={styles.vitalsLine}>🩺 {vitalsParts.join(' • ')}</Text>
                )}
                {(w.symptoms ?? []).length > 0 && (
                  <Text style={styles.symptomText}>Symptoms: {(w.symptoms ?? []).join(', ')}</Text>
                )}
              </View>
            );
          })
        )}

        {/* Follow-up Appointments & Document Vault */}
        <RecordsSection patientUsername={username} />

        {/* Clinical Event Timeline */}
        <Text style={styles.sectionTitle}>🕒 Clinical Events Timeline</Text>
        <View style={styles.card}>
          {((dossier?.events as Array<{ id: string; eventType: string; actorRole?: string; createdAt: string }>) ?? []).length === 0 ? (
            <Text style={styles.rowMeta}>No clinical events recorded yet.</Text>
          ) : (
            (dossier.events as Array<{ id: string; eventType: string; actorRole?: string; createdAt: string }>).slice(0, 20).map((ev) => {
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
    </SafeAreaView>
  );
}

function StatBox({ label, value, color }: { label: string; value: string; color: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={[styles.statBox, { borderTopColor: color, borderTopWidth: 3 }]}>
      <Text style={[styles.statVal, { color }]}>{value}</Text>
      <Text style={styles.statLbl}>{label}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md, backgroundColor: Colors.card, borderBottomWidth: 1, borderBottomColor: Colors.border },
  backBtn: { paddingVertical: 6, paddingRight: Spacing.sm },
  backText: { color: Colors.blueDark, fontWeight: '800', fontSize: FontSize.md },
  title: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.xs, color: Colors.textMuted },
  riskPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  riskPillText: { fontSize: FontSize.xs, fontWeight: '800' },
  content: { padding: Spacing.lg, paddingBottom: 48 },
  reportBtn: { backgroundColor: Colors.blue, borderRadius: Radius.full, paddingVertical: 11, alignItems: 'center', marginBottom: Spacing.md, ...Shadow.sm },
  reportBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
  vitalsLine: { fontSize: FontSize.xs, color: Colors.tealDark, fontWeight: '700', marginTop: 4 },
  statsRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.md },
  statBox: { flex: 1, backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.md, alignItems: 'center', ...Shadow.sm },
  statVal: { fontSize: FontSize.xl, fontWeight: '900' },
  statLbl: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain, marginTop: Spacing.sm, marginBottom: Spacing.sm },
  sectionHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  editProfileBtn: { backgroundColor: Colors.subtle, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 5 },
  editProfileText: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.blueDark },
  overrideNote: { fontSize: FontSize.xs, color: Colors.highText, fontWeight: '600', marginTop: 4 },
  profileInputRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
  profileInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.sm, paddingVertical: 8, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginTop: 4 },
  chartCard: { flexDirection: 'row', backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, gap: Spacing.xs, alignItems: 'flex-end', height: 140, ...Shadow.sm },
  dayCol: { flex: 1, alignItems: 'center', height: '100%', justifyContent: 'flex-end' },
  dayRate: { fontSize: 9, color: Colors.textMuted, marginBottom: 4 },
  dayBarBg: { width: '70%', flex: 1, backgroundColor: Colors.subtle, borderRadius: 4, overflow: 'hidden', justifyContent: 'flex-end' },
  dayBarFill: { width: '100%', borderRadius: 4 },
  dayName: { fontSize: 10, color: Colors.textMuted, marginTop: 4, fontWeight: '600' },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.sm, ...Shadow.sm },
  cardHeading: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain, marginBottom: 4 },
  bodyText: { fontSize: FontSize.sm, color: Colors.textMain },
  factorItem: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 3 },
  rowBorder: { paddingVertical: Spacing.xs, borderBottomWidth: 1, borderBottomColor: Colors.border },
  rowTitle: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  rowMeta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.sm },
  catChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: Colors.subtle },
  catChipActive: { backgroundColor: Colors.blue, borderColor: Colors.blue },
  catChipText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '600' },
  catChipTextActive: { color: Colors.white },
  noteInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, padding: Spacing.sm, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, minHeight: 72, textAlignVertical: 'top', marginBottom: Spacing.sm },
  saveBtn: { backgroundColor: Colors.blue, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', marginBottom: Spacing.md },
  saveBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
  noteItem: { borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: Spacing.sm, marginTop: Spacing.sm },
  noteTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 },
  noteCat: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.blueDark, textTransform: 'uppercase' },
  noteAuthor: { fontSize: FontSize.xs, color: Colors.textLight, marginTop: 4, fontStyle: 'italic' },
  statusBadge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: Radius.full },
  statusBadgeText: { fontSize: 10, fontWeight: '800' },
  symptomText: { fontSize: FontSize.xs, color: Colors.highText, marginTop: 4, fontWeight: '600' },
  timelineRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.sm, paddingVertical: Spacing.xs, borderBottomWidth: 1, borderBottomColor: Colors.border },
  timelineEmoji: { fontSize: 18, marginTop: 1 },
  timelineLabel: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
});
