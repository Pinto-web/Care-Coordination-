import React, { useState } from 'react';
import {
  View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl,
  Alert, ActivityIndicator, Modal, TextInput,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useCaregiverAlerts, useAcknowledgeAlert, useResolveAlert,
  useSubmitAlertFeedback, useClaimAlert, type FeedbackLabel,
} from '../../src/api/hooks';
import { useCaregiverStore } from '../../src/store/caregiver.store';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { LinkedPatientsPanel } from '../../src/components/CareCircle';
import { MlExplainBadge } from '../../src/components/MlExplainBadge';

type AlertItem = {
  id: string;
  title: string;
  message: string;
  severity: string;
  alertStrategy?: 'SEND' | 'GROUP' | 'DEFER';
  triggerType: string;
  acknowledged: boolean;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  digestSentAt?: string | null;
  feedbackLabel?: FeedbackLabel | null;
  mlConfidence?: number | null;
  mlReasoning?: string | null;
  mlTopFactorsJson?: string | null;
  claimedByName?: string | null;
  claimedAt?: string | null;
  handoffNote?: string | null;
  escalationTier?: number;
  createdAt: string;
  caregiverAction?: string;
};

const FEEDBACK_OPTIONS: Array<{ label: FeedbackLabel; title: string; emoji: string; desc: string }> = [
  { label: 'acted', emoji: '✅', title: 'Acted on it', desc: 'Checked in or helped the patient' },
  { label: 'not_acted', emoji: '⏸️', title: 'Not acted', desc: 'Acknowledged, no action needed' },
  { label: 'not_relevant', emoji: '🔕', title: 'Not relevant', desc: 'False alarm or noisy alert' },
];

const FEEDBACK_DISPLAY: Record<FeedbackLabel, string> = {
  acted: '✅ Acted',
  not_acted: '⏸️ Not acted',
  not_relevant: '🔕 Not relevant',
};

const RESOLUTION_REASONS = [
  'Action Taken — Assisted Patient',
  'Checked — Patient OK',
  'False Alarm',
  'Contacted Doctor',
] as const;

export default function CaregiverAlertsScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { selectedPatient: submitted, setSelectedPatient: setSubmitted } = useCaregiverStore();
  const { data: alerts, isLoading, refetch, isRefetching } = useCaregiverAlerts(submitted);
  const acknowledgeMutation = useAcknowledgeAlert();
  const resolveMutation = useResolveAlert();
  const feedbackMutation = useSubmitAlertFeedback();
  const claimMutation = useClaimAlert();

  const handleClaim = async (alertId: string) => {
    try {
      await claimMutation.mutateAsync({ id: alertId });
      Alert.alert('✋ Alert Claimed', 'Other family caregivers can now see you are handling this alert.');
    } catch {
      Alert.alert('Error', 'Could not claim alert.');
    }
  };

  // Modal state for resolving with 1-tap feedback OR rating an already-resolved alert
  const [modalTarget, setModalTarget] = useState<{ item: AlertItem; mode: 'resolve' | 'feedback' } | null>(null);
  const [note, setNote] = useState('');

  const handleAcknowledge = async (alertId: string) => {
    try {
      await acknowledgeMutation.mutateAsync({ id: alertId, action: 'Acknowledged & Contacted Resident' });
      Alert.alert('✅ Alert Acknowledged', 'The alert has been acknowledged and recorded.');
    } catch {
      Alert.alert('Error', 'Failed to acknowledge alert.');
    }
  };

  const openModal = (item: AlertItem, mode: 'resolve' | 'feedback') => {
    setNote('');
    setModalTarget({ item, mode });
  };

  const submitWithFeedback = async (feedbackLabel?: FeedbackLabel) => {
    if (!modalTarget) return;
    const { item, mode } = modalTarget;
    try {
      if (mode === 'resolve') {
        await resolveMutation.mutateAsync({
          id: item.id,
          note: note.trim() || 'Resolved after checking on resident',
          feedbackLabel,
        });
      } else if (feedbackLabel) {
        await feedbackMutation.mutateAsync({
          id: item.id,
          label: feedbackLabel,
          note: note.trim() || undefined,
        });
      }
      setModalTarget(null);
      setNote('');
    } catch {
      Alert.alert('Error', mode === 'resolve' ? 'Failed to resolve alert.' : 'Failed to save feedback.');
    }
  };

  const sevColor = (sev: string) => ({ CRITICAL: Colors.criticalText, HIGH: Colors.highText, MEDIUM: Colors.mediumText, LOW: Colors.lowText }[sev] ?? Colors.textMuted);
  const sevBg = (sev: string) => ({ CRITICAL: Colors.criticalBg, HIGH: Colors.highBg, MEDIUM: Colors.mediumBg, LOW: Colors.lowBg }[sev] ?? Colors.subtle);
  const busy = resolveMutation.isPending || feedbackMutation.isPending;

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>🔔 Caregiver Alerts</Text>
        <Text style={styles.sub}>Real-time patient safety alerts & digests</Text>
      </View>

      <View style={{ paddingHorizontal: Spacing.lg }}>
        <LinkedPatientsPanel selected={submitted} onSelect={setSubmitted} />
      </View>

      {!submitted ? (
        <View style={styles.emptyCard}>
          <Text style={styles.emptyEmoji}>👥</Text>
          <Text style={styles.emptyTitle}>Select or link a patient above</Text>
        </View>
      ) : isLoading ? (
        <ActivityIndicator color={Colors.indigo} style={{ marginTop: Spacing.xl }} />
      ) : (
        <FlatList
          data={(alerts as AlertItem[]) ?? []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.indigo} colors={[Colors.indigo]} progressBackgroundColor={Colors.card} />}
          ListEmptyComponent={() => (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyEmoji}>✅</Text>
              <Text style={styles.emptyTitle}>No alerts for this patient</Text>
            </View>
          )}
          renderItem={({ item }) => {
            const isResolved = !!item.resolvedAt;
            const isDigest = item.alertStrategy === 'GROUP' || item.alertStrategy === 'DEFER';
            return (
              <View style={[styles.alertCard, { borderLeftColor: sevColor(item.severity), backgroundColor: isResolved ? Colors.card : sevBg(item.severity) }]}>
                <View style={styles.alertTop}>
                  <View style={{ flex: 1 }}>
                    <View style={styles.tagRow}>
                      <Text style={[styles.alertSev, { color: sevColor(item.severity) }]}>{item.severity} ALERT</Text>
                      {isDigest && (
                        <View style={styles.digestPill}>
                          <Text style={styles.digestPillText}>
                            {item.digestSentAt ? '📦 Digest sent' : '📦 Queued for digest'}
                          </Text>
                        </View>
                      )}
                      {(item.escalationTier ?? 0) > 0 && !isResolved && (
                        <View style={[styles.digestPill, { backgroundColor: Colors.criticalBg }]}>
                          <Text style={[styles.digestPillText, { color: Colors.criticalText }]}>
                            ⚡ Escalated T{item.escalationTier}
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.alertTitle}>{item.title}</Text>
                    {item.claimedByName && !isResolved && (
                      <Text style={[styles.alertMeta, { color: Colors.indigoDark, fontWeight: '700', marginTop: 2 }]}>
                        ✋ Claimed by {item.claimedByName}{item.handoffNote ? ` — ${item.handoffNote}` : ''}
                      </Text>
                    )}
                  </View>
                  {isResolved ? (
                    <View style={styles.resolvedBadge}><Text style={styles.resolvedBadgeText}>✓ RESOLVED</Text></View>
                  ) : item.acknowledged ? (
                    <View style={styles.ackBadge}><Text style={styles.ackBadgeText}>✓ ACK</Text></View>
                  ) : null}
                </View>
                <Text style={styles.alertMsg}>{item.message}</Text>
                <MlExplainBadge
                  strategy={item.alertStrategy}
                  confidence={item.mlConfidence}
                  reasoning={item.mlReasoning}
                  topFactorsJson={item.mlTopFactorsJson}
                />
                <Text style={styles.alertMeta}>{new Date(item.createdAt).toLocaleString()}</Text>

                {!isResolved && item.triggerType !== 'SOS' && (
                  <View style={styles.btnRow}>
                    {!item.claimedByName && (
                      <TouchableOpacity
                        style={[styles.ackBtn, { backgroundColor: Colors.teal }, claimMutation.isPending && styles.btnDisabled]}
                        onPress={() => { void handleClaim(item.id); }}
                        disabled={claimMutation.isPending}
                        accessibilityRole="button"
                        accessibilityLabel="Claim alert"
                      >
                        <Text style={styles.ackBtnText}>✋ I've Got This</Text>
                      </TouchableOpacity>
                    )}
                    {!item.acknowledged && (
                      <TouchableOpacity
                        style={[styles.ackBtn, acknowledgeMutation.isPending && styles.btnDisabled]}
                        onPress={() => { void handleAcknowledge(item.id); }}
                        disabled={acknowledgeMutation.isPending}
                        accessibilityRole="button"
                        accessibilityLabel="Acknowledge alert"
                      >
                        <Text style={styles.ackBtnText}>✓ Acknowledge</Text>
                      </TouchableOpacity>
                    )}
                    <TouchableOpacity
                      style={[styles.resolveBtn, resolveMutation.isPending && styles.btnDisabled]}
                      onPress={() => openModal(item, 'resolve')}
                      disabled={resolveMutation.isPending}
                      accessibilityRole="button"
                      accessibilityLabel="Resolve alert"
                    >
                      <Text style={styles.resolveBtnText}>✓ Resolve</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {isResolved && (
                  <View style={styles.feedbackRow}>
                    {item.feedbackLabel ? (
                      <View style={styles.feedbackPill}>
                        <Text style={styles.feedbackPillText}>Feedback: {FEEDBACK_DISPLAY[item.feedbackLabel]}</Text>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={styles.rateBtn}
                        onPress={() => openModal(item, 'feedback')}
                        accessibilityRole="button"
                        accessibilityLabel="Rate alert usefulness"
                      >
                        <Text style={styles.rateBtnText}>💬 Add feedback</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                )}

                {item.caregiverAction && (
                  <Text style={styles.actionText}>Action: {item.caregiverAction}</Text>
                )}
              </View>
            );
          }}
        />
      )}

      {/* 1-Tap Feedback & Resolution Modal */}
      <Modal visible={!!modalTarget} transparent animationType="slide" onRequestClose={() => setModalTarget(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <Text style={styles.modalTitle}>
              {modalTarget?.mode === 'resolve' ? 'Resolve Alert & Rate Usefulness' : 'How useful was this alert?'}
            </Text>
            <Text style={styles.modalSub} numberOfLines={2}>
              {modalTarget?.item.title} — Your feedback trains the alert prioritizer to reduce noise.
            </Text>

            {modalTarget?.mode === 'resolve' && (
              <View style={styles.reasonRow}>
                {RESOLUTION_REASONS.map((r) => {
                  const active = note === r;
                  return (
                    <TouchableOpacity
                      key={r}
                      style={[styles.reasonChip, active && styles.reasonChipActive]}
                      onPress={() => setNote(r)}
                    >
                      <Text style={[styles.reasonChipText, active && styles.reasonChipTextActive]}>{r}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            <TextInput
              style={styles.noteInput}
              placeholder="Optional note (e.g. called patient, dose taken)..."
              placeholderTextColor={Colors.textLight}
              value={note}
              onChangeText={setNote}
              maxLength={500}
            />

            {FEEDBACK_OPTIONS.map((opt) => (
              <TouchableOpacity
                key={opt.label}
                style={[styles.feedbackOption, busy && styles.btnDisabled]}
                disabled={busy}
                onPress={() => { void submitWithFeedback(opt.label); }}
                accessibilityRole="button"
                accessibilityLabel={opt.title}
              >
                <Text style={styles.feedbackEmoji}>{opt.emoji}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.feedbackOptTitle}>{opt.title}</Text>
                  <Text style={styles.feedbackOptDesc}>{opt.desc}</Text>
                </View>
              </TouchableOpacity>
            ))}

            <View style={styles.modalFooter}>
              {modalTarget?.mode === 'resolve' && (
                <TouchableOpacity disabled={busy} onPress={() => { void submitWithFeedback(undefined); }}>
                  <Text style={styles.skipText}>Skip & Resolve</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity disabled={busy} onPress={() => setModalTarget(null)}>
                <Text style={styles.cancelText}>Cancel</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  list: { padding: Spacing.lg, paddingBottom: 40 },
  alertCard: { borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.md, borderLeftWidth: 5, ...Shadow.sm },
  alertTop: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: Spacing.sm },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, flexWrap: 'wrap' },
  alertSev: { fontSize: FontSize.xs, fontWeight: '800', letterSpacing: 1 },
  digestPill: { backgroundColor: Colors.indigoLight, paddingHorizontal: 7, paddingVertical: 2, borderRadius: Radius.full },
  digestPillText: { fontSize: 10, fontWeight: '700', color: Colors.indigoDark },
  alertTitle: { fontSize: FontSize.md, fontWeight: '700', color: Colors.textMain, marginTop: 2 },
  alertMsg: { fontSize: FontSize.sm, color: Colors.textMuted, marginBottom: Spacing.sm },
  alertMeta: { fontSize: FontSize.xs, color: Colors.textLight },
  ackBadge: { backgroundColor: Colors.pendingBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
  ackBadgeText: { fontSize: FontSize.xs, color: Colors.pendingText, fontWeight: '700' },
  resolvedBadge: { backgroundColor: Colors.takenBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
  resolvedBadgeText: { fontSize: FontSize.xs, color: Colors.takenText, fontWeight: '700' },
  btnRow: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
  ackBtn: { flex: 1, backgroundColor: Colors.indigo, borderRadius: Radius.full, paddingVertical: 10, alignItems: 'center' },
  ackBtnText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.sm },
  resolveBtn: { flex: 1, backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 10, alignItems: 'center' },
  resolveBtnText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.sm },
  btnDisabled: { opacity: 0.6 },
  feedbackRow: { flexDirection: 'row', alignItems: 'center', marginTop: Spacing.sm },
  feedbackPill: { backgroundColor: Colors.subtle, paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  feedbackPillText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMain },
  rateBtn: { borderWidth: 1.5, borderColor: Colors.indigoDark, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6 },
  rateBtnText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.indigoDark },
  actionText: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: Spacing.xs, fontStyle: 'italic' },
  emptyCard: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain, textAlign: 'center' },

  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: Colors.card, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, padding: Spacing.lg, paddingBottom: Spacing.xl },
  modalTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  modalSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 4, marginBottom: Spacing.md },
  reasonRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.sm },
  reasonChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: Colors.subtle },
  reasonChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  reasonChipText: { fontSize: 11, fontWeight: '700', color: Colors.textMuted },
  reasonChipTextActive: { color: Colors.white },
  noteInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.md },
  feedbackOption: { flexDirection: 'row', alignItems: 'center', gap: Spacing.md, backgroundColor: Colors.subtle, borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.sm, borderWidth: 1, borderColor: Colors.border },
  feedbackEmoji: { fontSize: 24 },
  feedbackOptTitle: { fontSize: FontSize.md, fontWeight: '700', color: Colors.textMain },
  feedbackOptDesc: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  modalFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.md, paddingHorizontal: Spacing.xs },
  skipText: { color: Colors.teal, fontWeight: '700', fontSize: FontSize.sm },
  cancelText: { color: Colors.textMuted, fontWeight: '700', fontSize: FontSize.sm },
});
