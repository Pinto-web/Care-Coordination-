import React, { useState } from 'react';
import {
  Modal, View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Alert,
} from 'react-native';
import { useReportSideEffect, useSideEffects } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

const SYMPTOM_PRESETS = [
  'Dizziness',
  'Nausea',
  'Rash / Itching',
  'Swelling',
  'Fatigue',
  'Headache',
  'Stomach Upset',
  'Shortness of Breath',
] as const;

const SEVERITIES: Array<{ key: 'Mild' | 'Moderate' | 'Severe'; desc: string }> = [
  { key: 'Mild', desc: 'Mild — logged for doctor' },
  { key: 'Moderate', desc: 'Moderate — flagged in queue' },
  { key: 'Severe', desc: 'Severe — alerts family & doctor now' },
];

export function SideEffectModal({
  visible,
  patientUsername,
  onClose,
}: {
  visible: boolean;
  patientUsername: string;
  onClose: () => void;
}) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const reportMutation = useReportSideEffect();
  const [symptom, setSymptom] = useState<string>('');
  const [severity, setSeverity] = useState<'Mild' | 'Moderate' | 'Severe'>('Mild');
  const [notes, setNotes] = useState('');

  const handleSubmit = async () => {
    if (symptom.trim().length < 2) {
      Alert.alert('Select a symptom', 'Tap a symptom chip or type how you feel.');
      return;
    }
    try {
      const res = await reportMutation.mutateAsync({
        patientUsername,
        symptom: symptom.trim(),
        severity,
        notes: notes.trim() || undefined,
      });
      const linked = res?.report?.linkedMedicationName;
      setSymptom('');
      setSeverity('Mild');
      setNotes('');
      onClose();
      Alert.alert(
        severity === 'Severe' ? '🚨 Severe Side Effect Alert Sent' : '✅ Side Effect Logged',
        linked
          ? `Recorded "${symptom.trim()}" (${severity}) and auto-linked to recent medication ${linked} for doctor review.`
          : `Recorded "${symptom.trim()}" (${severity}) for your doctor's Safety Review Queue.`,
      );
    } catch {
      Alert.alert('Error', 'Could not submit side-effect report.');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={styles.title}>🩺 Report a Side Effect (2 Taps)</Text>
          <Text style={styles.sub}>
            Automatically checks recent medication changes from the last 14 days and notifies your doctor.
          </Text>

          <Text style={styles.label}>1. What are you feeling?</Text>
          <View style={styles.chipRow}>
            {SYMPTOM_PRESETS.map((s) => (
              <TouchableOpacity
                key={s}
                style={[styles.chip, symptom === s && styles.chipActive]}
                onPress={() => setSymptom(s)}
              >
                <Text style={[styles.chipText, symptom === s && styles.chipTextActive]}>{s}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <TextInput
            style={styles.input}
            placeholder="Or type another symptom..."
            placeholderTextColor={Colors.textLight}
            value={symptom}
            onChangeText={setSymptom}
          />

          <Text style={styles.label}>2. How strong is it?</Text>
          <View style={{ gap: 6 }}>
            {SEVERITIES.map((sev) => (
              <TouchableOpacity
                key={sev.key}
                style={[
                  styles.sevBtn,
                  severity === sev.key && {
                    borderColor: sev.key === 'Severe' ? Colors.criticalText : Colors.indigo,
                    backgroundColor: sev.key === 'Severe' ? Colors.criticalBg : Colors.indigoLight,
                  },
                ]}
                onPress={() => setSeverity(sev.key)}
              >
                <Text
                  style={[
                    styles.sevText,
                    severity === sev.key && { color: sev.key === 'Severe' ? Colors.criticalText : Colors.indigoDark },
                  ]}
                >
                  {sev.desc}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <TextInput
            style={styles.input}
            placeholder="Optional short note (e.g. started 1 hr after morning pill)"
            placeholderTextColor={Colors.textLight}
            value={notes}
            onChangeText={setNotes}
          />

          <View style={styles.footerRow}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onClose}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.submitBtn, reportMutation.isPending && { opacity: 0.6 }]}
              disabled={reportMutation.isPending}
              onPress={() => { void handleSubmit(); }}
            >
              {reportMutation.isPending ? (
                <ActivityIndicator color={Colors.white} size="small" />
              ) : (
                <Text style={styles.submitText}>Submit Report</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function SideEffectSection({ patientUsername }: { patientUsername: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data: reports = [] } = useSideEffects(patientUsername);
  const [open, setOpen] = useState(false);

  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={{ flex: 1 }}>
          <Text style={styles.cardTitle}>🩺 Medication Side Effects</Text>
          <Text style={styles.cardSub}>2-tap symptom log auto-linked to recent prescriptions</Text>
        </View>
        <TouchableOpacity style={styles.reportBtn} onPress={() => setOpen(true)}>
          <Text style={styles.reportBtnText}>+ Report</Text>
        </TouchableOpacity>
      </View>

      {reports.slice(0, 4).map((r) => (
        <View key={r.id} style={styles.row}>
          <View style={{ flex: 1 }}>
            <Text style={styles.rowTitle}>
              {r.symptom} • <Text style={{ color: r.severity === 'Severe' ? Colors.criticalText : Colors.mediumText }}>{r.severity}</Text>
            </Text>
            <Text style={styles.rowMeta}>
              {r.linkedMedicationName ? `Linked: ${r.linkedMedicationName}${r.isRecentMedChange ? ' (new <14d)' : ''} • ` : ''}
              {r.reviewedAt ? `✓ Reviewed by ${r.reviewedByDoctor ?? 'Doctor'}` : 'Pending doctor review'}
            </Text>
          </View>
        </View>
      ))}

      <SideEffectModal visible={open} patientUsername={patientUsername} onClose={() => setOpen(false)} />
    </View>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'center', padding: Spacing.lg },
    sheet: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, gap: Spacing.sm },
    title: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 12, color: Colors.textMuted, lineHeight: 17 },
    label: { fontSize: 12, fontWeight: '800', color: Colors.textMain, marginTop: 2 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    chip: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 6, backgroundColor: Colors.subtle },
    chipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
    chipText: { fontSize: 11, fontWeight: '700', color: Colors.textMuted },
    chipTextActive: { color: Colors.white },
    input: {
      borderWidth: 1,
      borderColor: Colors.border,
      borderRadius: Radius.md,
      paddingHorizontal: 10,
      paddingVertical: 8,
      fontSize: FontSize.xs,
      color: Colors.textMain,
      backgroundColor: Colors.subtle,
    },
    sevBtn: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: 12, paddingVertical: 9, backgroundColor: Colors.subtle },
    sevText: { fontSize: 12, fontWeight: '700', color: Colors.textMain },
    footerRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.sm, marginTop: 4 },
    cancelBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: Radius.full, backgroundColor: Colors.subtle },
    cancelText: { color: Colors.textMuted, fontWeight: '700', fontSize: FontSize.xs },
    submitBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: Radius.full, backgroundColor: Colors.teal },
    submitText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
    card: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.md, gap: 6, ...Shadow.sm },
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    cardTitle: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
    cardSub: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    reportBtn: { backgroundColor: Colors.highBg, borderWidth: 1, borderColor: Colors.highText, paddingHorizontal: 12, paddingVertical: 6, borderRadius: Radius.full },
    reportBtnText: { color: Colors.highText, fontSize: 11, fontWeight: '800' },
    row: { borderTopWidth: 1, borderTopColor: Colors.border, paddingTop: 6, flexDirection: 'row', alignItems: 'center' },
    rowTitle: { fontSize: 12, fontWeight: '700', color: Colors.textMain },
    rowMeta: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
  });
