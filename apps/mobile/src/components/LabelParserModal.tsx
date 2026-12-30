import React, { useState } from 'react';
import {
  Modal, View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator, Alert, ScrollView,
} from 'react-native';
import { useParseMedicationLabel, type ParseLabelResponse } from '../api/hooks';
import { FontSize, Radius, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

interface LabelParserModalProps {
  visible: boolean;
  patientUsername: string;
  onClose: () => void;
  onApply: (result: ParseLabelResponse) => void;
}

export function LabelParserModal({ visible, patientUsername, onClose, onApply }: LabelParserModalProps) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const parseMutation = useParseMedicationLabel();
  const [labelText, setLabelText] = useState('');
  const [result, setResult] = useState<ParseLabelResponse | null>(null);

  const handleParse = async () => {
    if (!patientUsername.trim()) {
      Alert.alert('Patient Required', 'Enter the patient username first so safety checks can run.');
      return;
    }
    if (labelText.trim().length < 3) {
      Alert.alert('Label Text Required', 'Paste or type text from a prescription or pill bottle label.');
      return;
    }
    try {
      const res = await parseMutation.mutateAsync({
        patientUsername: patientUsername.trim().toLowerCase(),
        labelText: labelText.trim(),
      });
      setResult(res);
    } catch {
      Alert.alert('Parse Error', 'Could not parse the prescription label.');
    }
  };

  const resetAndClose = () => {
    setResult(null);
    setLabelText('');
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={resetAndClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <Text style={styles.title}>📷 Smart Prescription Label Parser</Text>
          <Text style={styles.sub}>
            Paste OCR text or type a prescription line (e.g. "Tab Metformin 500mg 1-0-1 after food #30") to extract fields & run live safety checks.
          </Text>

          <TextInput
            style={styles.input}
            placeholder="Rx: Tab Amlodipine 5mg OD morning after breakfast Qty 30"
            placeholderTextColor={Colors.textLight}
            multiline
            numberOfLines={3}
            value={labelText}
            onChangeText={setLabelText}
          />

          <TouchableOpacity
            style={[styles.parseBtn, parseMutation.isPending && { opacity: 0.6 }]}
            disabled={parseMutation.isPending}
            onPress={() => { void handleParse(); }}
          >
            {parseMutation.isPending ? (
              <ActivityIndicator color={Colors.white} size="small" />
            ) : (
              <Text style={styles.parseBtnText}>Parse & Run Safety Check</Text>
            )}
          </TouchableOpacity>

          {result && (
            <ScrollView style={styles.previewBox} nestedScrollEnabled>
              <Text style={styles.previewTitle}>
                Extracted ({result.parsed.confidence.toUpperCase()} confidence)
              </Text>
              <Text style={styles.previewLine}>Medicine: {result.parsed.medicationName || '—'}</Text>
              <Text style={styles.previewLine}>Dosage: {result.parsed.dosage}</Text>
              <Text style={styles.previewLine}>
                Schedule: {result.parsed.timeSlots.map((t) => t.slot).join(', ')} ({result.parsed.mealRelation})
              </Text>
              {result.parsed.pillsCount != null && (
                <Text style={styles.previewLine}>Quantity: {result.parsed.pillsCount} pills</Text>
              )}

              {result.safety && result.safety.warnings.length > 0 ? (
                <View style={styles.warnBox}>
                  <Text style={styles.warnHeading}>
                    ⚠️ {result.safety.warnings.length} Safety Alert(s) Detected
                  </Text>
                  {result.safety.warnings.slice(0, 3).map((w, idx) => (
                    <Text key={idx} style={styles.warnText}>
                      [{w.severity}] {w.summary}
                    </Text>
                  ))}
                </View>
              ) : (
                <Text style={styles.safeText}>✅ No immediate safety conflicts detected.</Text>
              )}
            </ScrollView>
          )}

          <View style={styles.footerRow}>
            <TouchableOpacity style={styles.cancelBtn} onPress={resetAndClose}>
              <Text style={styles.cancelText}>Cancel</Text>
            </TouchableOpacity>
            {result && (
              <TouchableOpacity
                style={styles.applyBtn}
                onPress={() => {
                  onApply(result);
                  resetAndClose();
                }}
              >
                <Text style={styles.applyText}>Apply to Form</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: 'rgba(15, 23, 42, 0.55)', justifyContent: 'center', padding: Spacing.lg },
    sheet: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, gap: Spacing.sm, maxHeight: '85%' },
    title: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 12, color: Colors.textMuted, lineHeight: 17 },
    input: {
      borderWidth: 1.5,
      borderColor: Colors.border,
      borderRadius: Radius.md,
      padding: Spacing.sm,
      fontSize: FontSize.sm,
      color: Colors.textMain,
      backgroundColor: Colors.subtle,
      minHeight: 72,
      textAlignVertical: 'top',
    },
    parseBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 11, alignItems: 'center' },
    parseBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
    previewBox: {
      backgroundColor: Colors.subtle,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: Colors.border,
      padding: Spacing.sm,
      maxHeight: 200,
    },
    previewTitle: { fontSize: 11, fontWeight: '800', color: Colors.indigoDark, marginBottom: 4 },
    previewLine: { fontSize: 12, color: Colors.textMain, marginBottom: 2, fontWeight: '600' },
    warnBox: { marginTop: 6, padding: 8, borderRadius: Radius.sm, backgroundColor: Colors.highBg },
    warnHeading: { fontSize: 11, fontWeight: '800', color: Colors.highText, marginBottom: 2 },
    warnText: { fontSize: 11, color: Colors.textMain, marginTop: 2 },
    safeText: { fontSize: 11, fontWeight: '700', color: Colors.takenText, marginTop: 6 },
    footerRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.sm, marginTop: 4 },
    cancelBtn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: Radius.full, backgroundColor: Colors.subtle },
    cancelText: { color: Colors.textMuted, fontWeight: '700', fontSize: FontSize.xs },
    applyBtn: { paddingHorizontal: 16, paddingVertical: 9, borderRadius: Radius.full, backgroundColor: Colors.indigo },
    applyText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
  });
