import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, Alert, ScrollView, Share, Modal } from 'react-native';
import {
  useLinkCode, useLinkedCaregivers, useRotateLinkCode, useRemoveCaregiver,
  useUpdateCaregiverRelationship, useLinkedPatients, useLinkPatient, useUnlinkPatient,
} from '../api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../theme';

const RELATIONSHIP_PRESETS = ['Daughter', 'Son', 'Spouse', 'Home Nurse', 'Sibling', 'Caregiver'] as const;

/** Patient: shows & rotates their link code, and lets them manage linked caregivers. */
export function PatientLinkCard() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data: code } = useLinkCode();
  const { data: caregivers } = useLinkedCaregivers();
  const rotateMutation = useRotateLinkCode();
  const removeMutation = useRemoveCaregiver();
  const updateRelMutation = useUpdateCaregiverRelationship();

  const [editing, setEditing] = useState<{ caregiverId: string; name: string; relationship: string } | null>(null);

  const handleRotate = () => {
    Alert.alert(
      'Rotate Link Code?',
      'Your old code will stop working for new caregivers. Currently linked caregivers will stay connected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Generate New Code',
          onPress: async () => {
            try {
              const res = await rotateMutation.mutateAsync();
              Alert.alert('🔄 New Link Code', `Your new code is ${res.linkCode}`);
            } catch {
              Alert.alert('Error', 'Could not rotate link code.');
            }
          },
        },
      ],
    );
  };

  const handleRemove = (caregiverId: string, name: string) => {
    Alert.alert(
      'Remove Caregiver?',
      `${name} will no longer receive your alerts or SOS notifications.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            try {
              await removeMutation.mutateAsync(caregiverId);
            } catch {
              Alert.alert('Error', 'Could not remove caregiver.');
            }
          },
        },
      ],
    );
  };

  const saveRelationship = async () => {
    if (!editing || !editing.relationship.trim()) return;
    try {
      await updateRelMutation.mutateAsync({ caregiverId: editing.caregiverId, relationship: editing.relationship.trim() });
      setEditing(null);
    } catch {
      Alert.alert('Error', 'Could not update relationship label.');
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.heading}>👨‍👩‍👧 Care circle</Text>
      <Text style={styles.body}>Give this code to a family member or carer. They enter it in their app to receive your alerts and SOS.</Text>
      <View style={styles.codeRow}>
        <Text style={styles.code} selectable accessibilityLabel={`Your link code is ${code?.linkCode?.split('').join(' ') ?? 'loading'}`}>
          {code?.linkCode ?? '······'}
        </Text>
        <TouchableOpacity
          style={styles.shareBtn}
          onPress={() => { if (code?.linkCode) void Share.share({ message: `Join my MedCare care circle with code ${code.linkCode}` }); }}
          accessibilityRole="button" accessibilityLabel="Share link code"
        >
          <Text style={styles.shareText}>Share</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.rotateBtn}
          disabled={rotateMutation.isPending}
          onPress={handleRotate}
          accessibilityRole="button" accessibilityLabel="Rotate link code"
        >
          <Text style={styles.rotateText}>🔄</Text>
        </TouchableOpacity>
      </View>

      {(caregivers ?? []).length === 0 ? (
        <Text style={styles.warn}>⚠️ No caregiver linked yet — nobody will be notified if you press SOS.</Text>
      ) : (
        (caregivers ?? []).map((c) => (
          <View key={c.caregiverId} style={styles.cgRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.person}>✅ {c.name}</Text>
              <Text style={styles.cgMeta}>{c.relationship || 'Caregiver'} • {c.email}</Text>
            </View>
            <TouchableOpacity
              style={styles.smallEditBtn}
              onPress={() => setEditing({ caregiverId: c.caregiverId, name: c.name, relationship: c.relationship || 'Caregiver' })}
            >
              <Text style={styles.smallEditText}>Edit</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.smallRemoveBtn}
              disabled={removeMutation.isPending}
              onPress={() => handleRemove(c.caregiverId, c.name)}
            >
              <Text style={styles.smallRemoveText}>Remove</Text>
            </TouchableOpacity>
          </View>
        ))
      )}

      {/* Relationship Label Modal */}
      <Modal visible={!!editing} transparent animationType="fade" onRequestClose={() => setEditing(null)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text style={styles.heading}>Relationship — {editing?.name}</Text>
            <View style={styles.presetRow}>
              {RELATIONSHIP_PRESETS.map((p) => (
                <TouchableOpacity
                  key={p}
                  style={[styles.presetChip, editing?.relationship === p && styles.presetChipActive]}
                  onPress={() => setEditing((prev) => (prev ? { ...prev, relationship: p } : null))}
                >
                  <Text style={[styles.presetText, editing?.relationship === p && styles.presetTextActive]}>{p}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput
              style={styles.modalInput}
              value={editing?.relationship ?? ''}
              onChangeText={(t) => setEditing((prev) => (prev ? { ...prev, relationship: t } : null))}
              placeholder="Custom relationship..."
              placeholderTextColor={Colors.textLight}
              maxLength={60}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity onPress={() => setEditing(null)}>
                <Text style={styles.cancelLink}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.saveRelBtn} disabled={updateRelMutation.isPending} onPress={() => { void saveRelationship(); }}>
                <Text style={styles.shareText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

/** Caregiver: link a patient with their code and pick from linked patients. */
export function LinkedPatientsPanel({ selected, onSelect }: { selected?: string; onSelect: (patientUsername: string) => void }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [code, setCode] = useState('');
  const { data: patients } = useLinkedPatients();
  const link = useLinkPatient();
  const unlink = useUnlinkPatient();

  useEffect(() => {
    if (!patients) return;
    if (!selected && patients.length > 0) {
      onSelect(patients[0]!.patientUsername);
    } else if (selected && !patients.some((p) => p.patientUsername === selected)) {
      onSelect(patients[0]?.patientUsername ?? '');
    }
  }, [patients, selected]);

  const submit = async () => {
    if (code.trim().length < 4) return;
    try {
      const res = await link.mutateAsync(code.trim());
      setCode('');
      onSelect(res.patient.patientUsername);
      Alert.alert('✅ Linked', `You will now receive alerts for ${res.patient.name}.`);
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not link. Check the code and try again.';
      Alert.alert('Link failed', msg);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.heading}>👥 My patients</Text>
      {(patients ?? []).length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: Spacing.sm }}>
          {(patients ?? []).map((p) => {
            const active = selected === p.patientUsername;
            return (
              <TouchableOpacity
                key={p.patientUsername}
                style={[styles.chip, active && styles.chipActive]}
                onPress={() => onSelect(p.patientUsername)}
                onLongPress={() => Alert.alert('Unlink patient?', `Stop receiving alerts for ${p.name}?`, [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Unlink', style: 'destructive', onPress: () => unlink.mutate(p.patientUsername) },
                ])}
                accessibilityRole="button" accessibilityLabel={`Select patient ${p.name}`}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>{p.name}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}
      <View style={styles.codeRow}>
        <TextInput
          style={styles.input}
          placeholder="Patient's link code"
          placeholderTextColor={Colors.textLight}
          value={code}
          onChangeText={(t) => setCode(t.toUpperCase())}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={8}
          onSubmitEditing={submit}
          accessibilityLabel="Patient link code"
        />
        <TouchableOpacity style={styles.linkBtn} onPress={submit} disabled={link.isPending} accessibilityRole="button" accessibilityLabel="Link patient">
          <Text style={styles.linkBtnText}>{link.isPending ? '…' : 'Link'}</Text>
        </TouchableOpacity>
      </View>
      <Text style={styles.hint}>Ask the patient for the code shown on their Home screen. Long-press a name to unlink.</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
  heading: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain, marginBottom: 4 },
  body: { fontSize: FontSize.sm, color: Colors.textMuted },
  codeRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, marginVertical: Spacing.sm },
  code: { flex: 1, fontSize: 28, fontWeight: '900', letterSpacing: 5, color: Colors.indigoDark, textAlign: 'center', backgroundColor: Colors.indigoLight, borderRadius: Radius.md, paddingVertical: 8 },
  shareBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 13 },
  shareText: { color: Colors.white, fontWeight: '700' },
  rotateBtn: { backgroundColor: Colors.subtle, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: 12, paddingVertical: 11 },
  rotateText: { fontSize: 16 },
  warn: { color: Colors.pendingText, backgroundColor: Colors.pendingBg, borderRadius: Radius.sm, padding: Spacing.sm, fontSize: FontSize.sm, fontWeight: '600' },
  cgRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, paddingTop: Spacing.sm, marginTop: Spacing.xs, borderTopWidth: 1, borderTopColor: Colors.border },
  person: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  cgMeta: { fontSize: FontSize.xs, color: Colors.textMuted },
  smallEditBtn: { backgroundColor: Colors.indigoLight, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5 },
  smallEditText: { color: Colors.indigoDark, fontWeight: '700', fontSize: FontSize.xs },
  smallRemoveBtn: { backgroundColor: Colors.missedBg, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5 },
  smallRemoveText: { color: Colors.missedText, fontWeight: '700', fontSize: FontSize.xs },
  chip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 14, paddingVertical: 8, marginRight: Spacing.sm, backgroundColor: Colors.card },
  chipActive: { backgroundColor: Colors.indigo, borderColor: Colors.indigo },
  chipText: { color: Colors.textMain, fontWeight: '700', fontSize: FontSize.sm },
  chipTextActive: { color: Colors.white },
  input: { flex: 1, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: FontSize.lg, fontWeight: '700', letterSpacing: 3, color: Colors.textMain, backgroundColor: Colors.card },
  linkBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.md, paddingHorizontal: Spacing.lg, paddingVertical: 14 },
  linkBtnText: { color: Colors.white, fontWeight: '800' },
  hint: { fontSize: FontSize.xs, color: Colors.textLight },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'center', padding: Spacing.lg },
  modalCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginVertical: Spacing.sm },
  presetChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: Colors.subtle },
  presetChipActive: { backgroundColor: Colors.indigo, borderColor: Colors.indigo },
  presetText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '600' },
  presetTextActive: { color: Colors.white },
  modalInput: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.md },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: Spacing.lg },
  cancelLink: { color: Colors.textMuted, fontWeight: '700' },
  saveRelBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.full, paddingHorizontal: Spacing.lg, paddingVertical: 10 },
});
