import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRiskAssessment, useSimulateMissed } from '../../src/api/hooks';
import { useCaregiverStore } from '../../src/store/caregiver.store';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { LinkedPatientsPanel } from '../../src/components/CareCircle';

export default function RiskScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { selectedPatient: submitted, setSelectedPatient: setSubmitted } = useCaregiverStore();
  const { data: risk, isLoading, refetch } = useRiskAssessment(submitted);
  const simulateMutation = useSimulateMissed();

  const handleSimulate = async () => {
    if (!submitted) { Alert.alert('Error', 'Enter a patient username first.'); return; }
    Alert.alert('Simulate Missed Event', `This will create a missed-dose alert for "${submitted}". Continue?`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Simulate', style: 'destructive', onPress: async () => {
        try {
          await simulateMutation.mutateAsync({ patientUsername: submitted });
          Alert.alert('✅ Event Simulated', 'Missed dose event and caregiver alert created. Refresh to see updated risk.');
          refetch();
        } catch (err: unknown) {
          const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Failed to simulate event.';
          Alert.alert('Error', msg);
        }
      }},
    ]);
  };

  const level = risk?.assessment?.riskLevel ?? 'LOW';
  const score = risk?.assessment?.riskScore ?? 0;
  const colorMap: Record<string, { text: string; bg: string }> = {
    CRITICAL: { text: Colors.criticalText, bg: Colors.criticalBg },
    HIGH:     { text: Colors.highText, bg: Colors.highBg },
    MEDIUM:   { text: Colors.mediumText, bg: Colors.mediumBg },
    LOW:      { text: Colors.lowText, bg: Colors.lowBg },
  };
  const palette = colorMap[level] ?? colorMap.LOW;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>⚠️ Risk Assessment</Text>
        <Text style={styles.sub}>AI-powered risk evaluation</Text>
      </View>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <LinkedPatientsPanel selected={submitted} onSelect={setSubmitted} />

        {!submitted ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyEmoji}>🧠</Text>
            <Text style={styles.emptyTitle}>Select or link a patient above</Text>
            <Text style={styles.emptySub}>The rule engine evaluates today's adherence & wellness data</Text>
          </View>
        ) : isLoading ? (
          <ActivityIndicator color={Colors.indigo} size="large" style={{ marginTop: Spacing.xl }} />
        ) : (
          <>
            {/* Risk Level Card */}
            <View style={[styles.riskCard, { backgroundColor: palette.bg, borderColor: palette.text }]}>
              <Text style={[styles.riskLevel, { color: palette.text }]}>{level}</Text>
              <Text style={[styles.riskScore, { color: palette.text }]}>Risk Score: {score}</Text>
              <Text style={styles.riskRec}>{risk?.assessment?.recommendation}</Text>
            </View>

            {/* Risk Factors */}
            {(risk?.assessment?.riskFactors ?? []).length > 0 && (
              <>
                <Text style={styles.sectionTitle}>Risk Factors</Text>
                {(risk?.assessment?.riskFactors as string[]).map((f: string, i: number) => (
                  <View key={i} style={styles.factorRow}>
                    <Text style={styles.factorBullet}>•</Text>
                    <Text style={styles.factorText}>{f}</Text>
                  </View>
                ))}
              </>
            )}

            {/* Triggered Rules */}
            {(risk?.ruleEngineExplanation?.triggeredRules ?? []).length > 0 && (
              <>
                <Text style={styles.sectionTitle}>Triggered Rules</Text>
                {(risk?.ruleEngineExplanation?.triggeredRules as string[]).map((r: string, i: number) => (
                  <View key={i} style={styles.ruleRow}>
                    <Text style={styles.ruleBullet}>⚡</Text>
                    <Text style={styles.ruleText}>{r}</Text>
                  </View>
                ))}
              </>
            )}

            {/* Safety Note */}
            <View style={styles.safetyNote}>
              <Text style={styles.safetyTitle}>🛡️ Safety Invariant</Text>
              <Text style={styles.safetyText}>{risk?.ruleEngineExplanation?.safetyRule}</Text>
            </View>

            {/* Simulate */}
            <TouchableOpacity
              style={[styles.simulateBtn, simulateMutation.isPending && styles.simulateBtnDisabled]}
              onPress={handleSimulate}
              disabled={simulateMutation.isPending}
              accessibilityRole="button"
              accessibilityLabel="Simulate missed event"
            >
              {simulateMutation.isPending
                ? <ActivityIndicator color={Colors.white} />
                : <Text style={styles.simulateBtnText}>🧪 Simulate Missed Event (Demo)</Text>
              }
            </TouchableOpacity>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  content: { padding: Spacing.lg, paddingBottom: 40 },
  searchRow: { flexDirection: 'row', gap: Spacing.sm, marginBottom: Spacing.lg },
  searchInput: { flex: 1, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.card },
  searchBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.md, paddingHorizontal: Spacing.md, justifyContent: 'center' },
  searchBtnText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.sm },
  riskCard: { borderRadius: Radius.lg, padding: Spacing.xl, alignItems: 'center', marginBottom: Spacing.lg, borderWidth: 2, ...Shadow.md },
  riskLevel: { fontSize: 48, fontWeight: '900' },
  riskScore: { fontSize: FontSize.md, fontWeight: '700', marginBottom: Spacing.sm },
  riskRec: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center' },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain, marginBottom: Spacing.sm, marginTop: Spacing.sm },
  factorRow: { flexDirection: 'row', marginBottom: Spacing.xs, backgroundColor: Colors.card, borderRadius: Radius.sm, padding: Spacing.sm },
  factorBullet: { color: Colors.highText, fontWeight: '900', marginRight: Spacing.sm, fontSize: FontSize.lg },
  factorText: { flex: 1, color: Colors.textMain, fontSize: FontSize.sm },
  ruleRow: { flexDirection: 'row', marginBottom: Spacing.xs, alignItems: 'flex-start' },
  ruleBullet: { marginRight: Spacing.sm, fontSize: FontSize.sm },
  ruleText: { flex: 1, color: Colors.textMuted, fontSize: FontSize.sm },
  safetyNote: { backgroundColor: Colors.indigoLight, borderRadius: Radius.md, padding: Spacing.md, marginTop: Spacing.md, borderLeftWidth: 4, borderLeftColor: Colors.indigo },
  safetyTitle: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.indigoDark, marginBottom: 4 },
  safetyText: { fontSize: FontSize.xs, color: Colors.indigoDark },
  simulateBtn: { backgroundColor: Colors.emergency, borderRadius: Radius.full, paddingVertical: 14, alignItems: 'center', marginTop: Spacing.lg, ...Shadow.sm },
  simulateBtnDisabled: { opacity: 0.6 },
  simulateBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
  emptyCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.xxl, alignItems: 'center', ...Shadow.sm },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain },
  emptySub: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.sm },
});
