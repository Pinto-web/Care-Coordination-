import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../../src/store/auth.store';
import {
  useAddMedication, useCheckInteractions,
  type DrugInteractionWarning, type InteractionWarningType, type ParseLabelResponse,
} from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { LabelParserModal } from '../../src/components/LabelParserModal';

const SLOTS = ['Morning', 'Afternoon', 'Evening', 'Night'] as const;
const SLOT_TIMES: Record<string, string> = { Morning: '08:00 AM', Afternoon: '01:00 PM', Evening: '06:00 PM', Night: '10:00 PM' };
const CRIT = ['low', 'medium', 'high', 'critical'] as const;
const MEAL = ['Before Meal', 'After Meal', 'With Meal', 'Empty Stomach', 'Anytime'] as const;

const WARNING_BADGE: Record<InteractionWarningType, string> = {
  ALLERGY_CONFLICT: 'ALLERGY',
  DRUG_INTERACTION: 'INTERACTION',
  DISEASE_CONTRAINDICATION: 'CONDITION',
  DUPLICATE_THERAPY: 'DUPLICATE',
  TIMING_SPACING: 'TIMING',
  DOSE_CEILING: 'DOSE LIMIT',
  RENAL_AGE_GUARDRAIL: 'RENAL / AGE',
  FDA_LABEL_CAUTION: 'FDA LABEL',
};

export default function PrescribeScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user } = useAuthStore();
  const addMutation = useAddMedication();
  const checkInteractions = useCheckInteractions();

  const [patientUsername, setPatientUsername] = useState('');
  const [name, setName] = useState('');
  const [dosage, setDosage] = useState('');
  const [category, setCategory] = useState('');
  const [criticality, setCriticality] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [mealRelation, setMealRelation] = useState('With Meal');
  const [selectedSlots, setSelectedSlots] = useState<string[]>(['Morning']);
  const [warnings, setWarnings] = useState<DrugInteractionWarning[]>([]);
  const [resolvedIngredients, setResolvedIngredients] = useState<string[]>([]);
  const [requiresOverrideReason, setRequiresOverrideReason] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [parserOpen, setParserOpen] = useState(false);

  const applyParsedLabel = (res: ParseLabelResponse) => {
    if (res.parsed.medicationName) setName(res.parsed.medicationName);
    if (res.parsed.dosage) setDosage(res.parsed.dosage);
    if (res.parsed.timeSlots.length > 0) setSelectedSlots(res.parsed.timeSlots.map((t) => t.slot));
    if (res.parsed.mealRelation) setMealRelation(res.parsed.mealRelation);
    if (res.safety) {
      setWarnings(res.safety.warnings ?? []);
      setResolvedIngredients(res.safety.normalizedDrug?.genericIngredients ?? []);
      setRequiresOverrideReason(Boolean(res.safety.hasHighSeverity));
    }
  };

  const clearSafetyState = () => {
    setWarnings([]);
    setResolvedIngredients([]);
    setRequiresOverrideReason(false);
    setOverrideReason('');
  };

  const toggleSlot = (s: string) => {
    setSelectedSlots(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s]);
    clearSafetyState();
  };

  const applyRecommendedSlot = (slot: string) => {
    setSelectedSlots([slot]);
    setWarnings((prev) => prev.filter((w) => w.type !== 'TIMING_SPACING'));
    setRequiresOverrideReason(false);
    setOverrideReason('');
  };

  const executePrescribe = async (reason?: string) => {
    try {
      await addMutation.mutateAsync({
        patientUsername: patientUsername.trim().toLowerCase(),
        name: name.trim(),
        dosage: dosage.trim(),
        category: category.trim() || 'General',
        criticality,
        mealRelation,
        prescribedByDoctor: user?.name ?? 'Doctor',
        nfcCode: `NFC-${Date.now().toString(36).toUpperCase()}`,
        timeSlots: selectedSlots.map(s => ({ slot: s, time: SLOT_TIMES[s] })),
        pillsRemaining: 30,
        refillThreshold: 7,
        ...(reason?.trim() ? { overrideReason: reason.trim() } : {}),
      });
      Alert.alert('✅ Prescription Added', `${name} has been prescribed for ${patientUsername}.`);
      setPatientUsername(''); setName(''); setDosage(''); setCategory('');
      setCriticality('medium'); setMealRelation('With Meal'); setSelectedSlots(['Morning']);
      setWarnings([]); setResolvedIngredients([]); setRequiresOverrideReason(false); setOverrideReason('');
    } catch (err: unknown) {
      const data = (err as { response?: { data?: { error?: string; warnings?: DrugInteractionWarning[]; requiresOverrideReason?: boolean } } })?.response?.data;
      if (data?.warnings?.length) setWarnings(data.warnings);
      if (data?.requiresOverrideReason) setRequiresOverrideReason(true);
      const msg = data?.error ?? 'Failed to prescribe medication.';
      Alert.alert('Safety Check', msg);
    }
  };

  const handleSubmit = async () => {
    if (!patientUsername.trim() || !name.trim() || !dosage.trim()) {
      Alert.alert('Validation Error', 'Patient username, medication name, and dosage are required.');
      return;
    }
    if (selectedSlots.length === 0) {
      Alert.alert('Validation Error', 'Select at least one dosage time slot.');
      return;
    }
    const timeSlots = selectedSlots.map(s => ({ slot: s, time: SLOT_TIMES[s] }));
    try {
      const check = await checkInteractions.mutateAsync({
        patientUsername: patientUsername.trim().toLowerCase(),
        medicationName: name.trim(),
        dosage: dosage.trim(),
        timeSlots,
      });
      const found = check.warnings ?? [];
      setWarnings(found);
      setResolvedIngredients(check.normalizedDrug?.genericIngredients ?? []);
      if (check.hasHighSeverity) {
        setRequiresOverrideReason(true);
        if (overrideReason.trim().length < 5) {
          Alert.alert(
            '🛡️ High-Severity Safety Alert',
            'Review the safety alerts below and enter a clinical override rationale (min 5 characters) before prescribing.',
          );
          return;
        }
        await executePrescribe(overrideReason);
        return;
      }
      setRequiresOverrideReason(false);
      if (found.length > 0) {
        const summary = found.map((w) => `[${WARNING_BADGE[w.type]}] ${w.summary}`).join('\n\n');
        Alert.alert('⚠️ Clinical Safety Caution', `${summary}\n\nProceed with prescribing ${name.trim()}?`, [
          { text: 'Cancel & Review', style: 'cancel' },
          { text: 'Prescribe Anyway', style: 'destructive', onPress: () => { void executePrescribe(); } },
        ]);
        return;
      }
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number; data?: { error?: string } } })?.response?.status;
      if (status && status >= 400 && status < 500) {
        const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Safety check failed.';
        Alert.alert('Validation Error', msg);
        return;
      }
      // Network/5xx hiccup on pre-check — fall through so server-side POST policy still validates
      await executePrescribe(overrideReason || undefined);
      return;
    }
    await executePrescribe();
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>💊 Prescribe Medication</Text>
        <Text style={styles.sub}>Add a prescription for a patient</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <TouchableOpacity
          style={{
            backgroundColor: Colors.indigoLight,
            borderWidth: 1,
            borderColor: Colors.indigo,
            borderRadius: Radius.md,
            paddingVertical: 10,
            paddingHorizontal: Spacing.md,
            alignItems: 'center',
            marginBottom: Spacing.md,
          }}
          onPress={() => setParserOpen(true)}
        >
          <Text style={{ color: Colors.indigoDark, fontWeight: '800', fontSize: FontSize.xs }}>
            📷 Smart Prescription Label Parser (OCR / Paste)
          </Text>
        </TouchableOpacity>
        <LabelParserModal
          visible={parserOpen}
          patientUsername={patientUsername}
          onClose={() => setParserOpen(false)}
          onApply={applyParsedLabel}
        />

        {[
          { label: 'Patient Username *', value: patientUsername, setter: (v: string) => { setPatientUsername(v); clearSafetyState(); }, placeholder: 'e.g. john doe', lower: true },
          { label: 'Medication Name *', value: name, setter: (v: string) => { setName(v); clearSafetyState(); }, placeholder: 'e.g. Metformin' },
          { label: 'Dosage *', value: dosage, setter: (v: string) => { setDosage(v); clearSafetyState(); }, placeholder: 'e.g. 500 mg' },
          { label: 'Category', value: category, setter: setCategory, placeholder: 'e.g. Antidiabetic' },
        ].map(f => (
          <View key={f.label} style={styles.fieldGroup}>
            <Text style={styles.label}>{f.label}</Text>
            <TextInput
              style={styles.input}
              placeholder={f.placeholder}
              placeholderTextColor={Colors.textLight}
              value={f.value}
              onChangeText={f.setter}
              autoCapitalize={f.lower ? 'none' : 'sentences'}
              autoCorrect={false}
            />
          </View>
        ))}

        {/* Criticality */}
        <Text style={styles.label}>Criticality</Text>
        <View style={styles.optRow}>
          {CRIT.map(c => (
            <TouchableOpacity key={c} style={[styles.optChip, criticality === c && styles.optChipActive]} onPress={() => setCriticality(c)}>
              <Text style={[styles.optChipText, criticality === c && styles.optChipTextActive]}>{c}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Meal Relation */}
        <Text style={styles.label}>Meal Relation</Text>
        <View style={styles.optRow}>
          {MEAL.map(m => (
            <TouchableOpacity key={m} style={[styles.optChip, mealRelation === m && styles.optChipActive]} onPress={() => setMealRelation(m)}>
              <Text style={[styles.optChipText, mealRelation === m && styles.optChipTextActive]}>{m}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {/* Time Slots */}
        <Text style={styles.label}>Dosage Schedule *</Text>
        <View style={styles.optRow}>
          {SLOTS.map(s => (
            <TouchableOpacity key={s} style={[styles.slotChip, selectedSlots.includes(s) && styles.slotChipActive]} onPress={() => toggleSlot(s)}>
              <Text style={[styles.optChipText, selectedSlots.includes(s) && styles.optChipTextActive]}>{s}</Text>
              <Text style={[styles.slotTime, selectedSlots.includes(s) && styles.optChipTextActive]}>{SLOT_TIMES[s]}</Text>
            </TouchableOpacity>
          ))}
        </View>

        {resolvedIngredients.length > 0 && (
          <View style={styles.resolvedPill}>
            <Text style={styles.resolvedText}>
              🧬 Resolved active ingredients: {resolvedIngredients.join(', ')}
            </Text>
          </View>
        )}

        {warnings.length > 0 && (
          <View style={styles.warnBox}>
            <Text style={styles.warnTitle}>⚠️ Clinical Safety Alerts ({warnings.length})</Text>
            {warnings.map((w, i) => (
              <View key={i} style={styles.warnItem}>
                <Text style={styles.warnBadge}>
                  [{w.severity} • {WARNING_BADGE[w.type]}]
                </Text>
                <Text style={styles.warnText}>{w.summary}</Text>
                <Text style={styles.warnGuidance}>{w.guidance}</Text>
                {w.type === 'TIMING_SPACING' && w.recommendedSlot && (
                  <TouchableOpacity
                    style={styles.suggestSlotBtn}
                    onPress={() => applyRecommendedSlot(w.recommendedSlot!)}
                  >
                    <Text style={styles.suggestSlotText}>
                      Switch schedule to {w.recommendedSlot} ({SLOT_TIMES[w.recommendedSlot]})
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            ))}

            {requiresOverrideReason && (
              <View style={styles.overrideBox}>
                <Text style={styles.overrideLabel}>
                  Required Clinical Override Rationale (logged to audit trail) *
                </Text>
                <TextInput
                  style={styles.overrideInput}
                  placeholder="e.g. Benefit outweighs risk; monitoring INR/creatinine weekly"
                  placeholderTextColor={Colors.textLight}
                  value={overrideReason}
                  onChangeText={setOverrideReason}
                  maxLength={500}
                  multiline
                />
              </View>
            )}
          </View>
        )}

        <TouchableOpacity
          style={[styles.submitBtn, (addMutation.isPending || checkInteractions.isPending) && styles.submitBtnDisabled]}
          onPress={handleSubmit}
          disabled={addMutation.isPending || checkInteractions.isPending}
          accessibilityRole="button"
          accessibilityLabel="Prescribe medication"
        >
          {(addMutation.isPending || checkInteractions.isPending)
            ? <ActivityIndicator color={Colors.white} />
            : <Text style={styles.submitText}>
                {requiresOverrideReason ? '✅ Confirm Audited Clinical Override' : '✅ Prescribe Medication'}
              </Text>
          }
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  content: { padding: Spacing.lg, paddingBottom: 48 },
  fieldGroup: { marginBottom: Spacing.md },
  label: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted, marginBottom: 6, marginTop: Spacing.sm },
  input: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.card },
  optRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.sm },
  optChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 8, backgroundColor: Colors.subtle },
  optChipActive: { backgroundColor: Colors.blue, borderColor: Colors.blue },
  optChipText: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '600' },
  optChipTextActive: { color: Colors.white },
  slotChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 8, alignItems: 'center', backgroundColor: Colors.subtle },
  slotChipActive: { backgroundColor: Colors.blue, borderColor: Colors.blue },
  slotTime: { fontSize: 10, color: Colors.textLight, marginTop: 2 },
  warnBox: { backgroundColor: Colors.missedBg, borderWidth: 1.5, borderColor: Colors.missedBorder, borderRadius: Radius.md, padding: Spacing.md, marginTop: Spacing.sm },
  resolvedPill: { backgroundColor: Colors.subtle, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 8, marginTop: Spacing.sm },
  resolvedText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '700' },
  warnTitle: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.missedText, marginBottom: 6 },
  warnItem: { paddingVertical: 6, borderTopWidth: 1, borderTopColor: Colors.missedBorder },
  warnBadge: { fontSize: 10, fontWeight: '800', color: Colors.missedText },
  warnText: { fontSize: FontSize.xs, color: Colors.textMain, marginTop: 2, fontWeight: '600' },
  warnGuidance: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  suggestSlotBtn: { alignSelf: 'flex-start', marginTop: 6, backgroundColor: Colors.blue, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 5 },
  suggestSlotText: { color: Colors.white, fontSize: 11, fontWeight: '700' },
  overrideBox: { marginTop: Spacing.sm, paddingTop: Spacing.sm, borderTopWidth: 1.5, borderTopColor: Colors.missedBorder },
  overrideLabel: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.missedText, marginBottom: 6 },
  overrideInput: { borderWidth: 1.5, borderColor: Colors.missedBorder, borderRadius: Radius.md, paddingHorizontal: Spacing.sm, paddingVertical: 8, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.card, minHeight: 60, textAlignVertical: 'top' },
  submitBtn: { backgroundColor: Colors.blue, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center', marginTop: Spacing.lg, ...Shadow.md },
  submitBtnDisabled: { opacity: 0.6 },
  submitText: { color: Colors.white, fontSize: FontSize.md, fontWeight: '800' },
});
