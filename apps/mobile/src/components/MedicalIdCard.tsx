import React, { useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Alert, Linking,
} from 'react-native';
import { useMedicalId, useUpdateMedicalId } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'] as const;

export function MedicalIdCard({ patientUsername, editable = true }: { patientUsername: string; editable?: boolean }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data, isLoading } = useMedicalId(patientUsername);
  const updateMutation = useUpdateMedicalId();

  const [editing, setEditing] = useState(false);
  const [bloodGroup, setBloodGroup] = useState<string>('Unknown');
  const [iceName, setIceName] = useState('');
  const [icePhone, setIcePhone] = useState('');
  const [iceRelation, setIceRelation] = useState('');
  const [notes, setNotes] = useState('');

  const startEdit = () => {
    const p = data?.patient;
    setBloodGroup(p?.bloodGroup ?? 'Unknown');
    setIceName(p?.emergencyContactName ?? '');
    setIcePhone(p?.emergencyContactPhone ?? '');
    setIceRelation(p?.emergencyContactRelation ?? '');
    setNotes(p?.medicalIdNotes ?? '');
    setEditing(true);
  };

  const handleSave = async () => {
    try {
      await updateMutation.mutateAsync({
        patientUsername,
        bloodGroup,
        emergencyContactName: iceName.trim() || null,
        emergencyContactPhone: icePhone.trim() || null,
        emergencyContactRelation: iceRelation.trim() || null,
        medicalIdNotes: notes.trim() || null,
      });
      setEditing(false);
      Alert.alert('✅ Medical ID Saved', 'Emergency ICE details updated.');
    } catch {
      Alert.alert('Error', 'Could not update Medical ID.');
    }
  };

  const callIce = () => {
    const phone = data?.patient?.emergencyContactPhone;
    if (!phone) return;
    void Linking.openURL(`tel:${phone.replace(/[^+\d]/g, '')}`).catch(() => {
      Alert.alert('Emergency Contact', `${data?.patient?.emergencyContactName ?? 'Contact'}: ${phone}`);
    });
  };

  if (isLoading) {
    return (
      <View style={styles.card}>
        <ActivityIndicator color={Colors.criticalText} size="small" />
      </View>
    );
  }
  if (!data) return null;

  const p = data.patient;

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>🆘 Emergency Medical ID (ICE)</Text>
          <Text style={styles.sub}>Critical info for paramedics & emergency visits</Text>
        </View>
        {editable && (
          <TouchableOpacity style={styles.editBtn} onPress={() => (editing ? setEditing(false) : startEdit())}>
            <Text style={styles.editBtnText}>{editing ? 'Cancel' : 'Edit'}</Text>
          </TouchableOpacity>
        )}
      </View>

      {editing ? (
        <View style={styles.form}>
          <Text style={styles.fieldLabel}>Blood Group</Text>
          <View style={styles.chipRow}>
            {BLOOD_GROUPS.map((bg) => (
              <TouchableOpacity
                key={bg}
                style={[styles.bgChip, bloodGroup === bg && styles.bgChipActive]}
                onPress={() => setBloodGroup(bg)}
              >
                <Text style={[styles.bgChipText, bloodGroup === bg && styles.bgChipTextActive]}>{bg}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.fieldLabel}>Emergency Contact Name</Text>
          <TextInput style={styles.input} placeholder="e.g. Priya Menon" placeholderTextColor={Colors.textLight} value={iceName} onChangeText={setIceName} />

          <Text style={styles.fieldLabel}>Emergency Phone</Text>
          <TextInput style={styles.input} placeholder="e.g. +91 98765 43210" placeholderTextColor={Colors.textLight} keyboardType="phone-pad" value={icePhone} onChangeText={setIcePhone} />

          <Text style={styles.fieldLabel}>Relationship</Text>
          <TextInput style={styles.input} placeholder="e.g. Daughter / Spouse" placeholderTextColor={Colors.textLight} value={iceRelation} onChangeText={setIceRelation} />

          <Text style={styles.fieldLabel}>Paramedic / ER Notes</Text>
          <TextInput
            style={[styles.input, { minHeight: 56 }]}
            placeholder="e.g. Pacemaker implanted 2023, hard of hearing in left ear"
            placeholderTextColor={Colors.textLight}
            multiline
            value={notes}
            onChangeText={setNotes}
          />

          <TouchableOpacity
            style={[styles.saveBtn, updateMutation.isPending && { opacity: 0.6 }]}
            disabled={updateMutation.isPending}
            onPress={() => { void handleSave(); }}
          >
            <Text style={styles.saveBtnText}>{updateMutation.isPending ? 'Saving…' : 'Save Medical ID'}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <>
          <View style={styles.kpiRow}>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiVal}>{p.bloodGroup ?? 'Not set'}</Text>
              <Text style={styles.kpiLabel}>Blood Group</Text>
            </View>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiVal}>{p.age != null ? `${p.age}y` : '—'}</Text>
              <Text style={styles.kpiLabel}>Age</Text>
            </View>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiVal}>{p.egfr != null ? `${p.egfr}` : '—'}</Text>
              <Text style={styles.kpiLabel}>eGFR</Text>
            </View>
          </View>

          <View style={styles.iceRow}>
            <View style={{ flex: 1 }}>
              <Text style={styles.sectionLabel}>Emergency Contact (ICE)</Text>
              <Text style={styles.bodyText}>
                {p.emergencyContactName
                  ? `${p.emergencyContactName}${p.emergencyContactRelation ? ` (${p.emergencyContactRelation})` : ''} — ${p.emergencyContactPhone ?? 'No phone'}`
                  : 'Tap Edit to add an emergency contact'}
              </Text>
            </View>
            {p.emergencyContactPhone ? (
              <TouchableOpacity style={styles.callBtn} onPress={callIce}>
                <Text style={styles.callBtnText}>📞 Call</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {data.allergies.length > 0 && (
            <View style={styles.block}>
              <Text style={styles.sectionLabel}>Known Allergies</Text>
              <View style={styles.chipRow}>
                {data.allergies.map((a) => (
                  <View key={a.id} style={styles.allergyPill}>
                    <Text style={styles.allergyText}>⚠️ {a.allergen}{a.severity ? ` (${a.severity})` : ''}</Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {data.criticalMedications.length > 0 && (
            <View style={styles.block}>
              <Text style={styles.sectionLabel}>High-Risk / Critical Medications</Text>
              <View style={styles.chipRow}>
                {data.criticalMedications.map((m) => (
                  <View key={m.id} style={styles.medPill}>
                    <Text style={styles.medPillText}>💊 {m.name} {m.dosage}</Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {data.conditions.length > 0 && (
            <View style={styles.block}>
              <Text style={styles.sectionLabel}>Conditions</Text>
              <Text style={styles.bodyText}>{data.conditions.map((c) => c.diseaseName).join(' • ')}</Text>
            </View>
          )}

          {p.medicalIdNotes ? (
            <View style={styles.block}>
              <Text style={styles.sectionLabel}>ER / Paramedic Notes</Text>
              <Text style={styles.bodyText}>{p.medicalIdNotes}</Text>
            </View>
          ) : null}

          <Text style={styles.footerMeta}>
            Doctor: {p.assignedDoctorName ? `Dr. ${p.assignedDoctorName}` : 'Unassigned'} • {p.hospital ?? 'General Hospital'}
          </Text>
        </>
      )}
    </View>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: Colors.card,
      borderRadius: Radius.lg,
      borderWidth: 1.5,
      borderColor: Colors.criticalText,
      borderLeftWidth: 5,
      padding: Spacing.md,
      marginBottom: Spacing.md,
      gap: Spacing.xs,
      ...Shadow.sm,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    title: { fontSize: FontSize.sm, fontWeight: '900', color: Colors.criticalText },
    sub: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    editBtn: { backgroundColor: Colors.subtle, paddingHorizontal: 12, paddingVertical: 5, borderRadius: Radius.full },
    editBtnText: { fontSize: 11, fontWeight: '800', color: Colors.textMain },
    kpiRow: { flexDirection: 'row', gap: Spacing.xs, marginTop: 4 },
    kpiBox: { flex: 1, backgroundColor: Colors.subtle, borderRadius: Radius.md, paddingVertical: 7, alignItems: 'center' },
    kpiVal: { fontSize: FontSize.sm, fontWeight: '900', color: Colors.textMain },
    kpiLabel: { fontSize: 10, color: Colors.textMuted, fontWeight: '600' },
    iceRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: 4, paddingTop: 6, borderTopWidth: 1, borderTopColor: Colors.border },
    callBtn: { backgroundColor: Colors.criticalText, paddingHorizontal: 12, paddingVertical: 7, borderRadius: Radius.full },
    callBtnText: { color: Colors.white, fontSize: 11, fontWeight: '800' },
    block: { marginTop: 4 },
    sectionLabel: { fontSize: 10, fontWeight: '800', color: Colors.textMuted, textTransform: 'uppercase' },
    bodyText: { fontSize: 12, color: Colors.textMain, marginTop: 2, lineHeight: 17 },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 },
    allergyPill: { backgroundColor: Colors.criticalBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
    allergyText: { fontSize: 11, fontWeight: '700', color: Colors.criticalText },
    medPill: { backgroundColor: Colors.highBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
    medPillText: { fontSize: 11, fontWeight: '700', color: Colors.highText },
    footerMeta: { fontSize: 10, color: Colors.textMuted, marginTop: 4 },
    form: { gap: 6, marginTop: 4 },
    fieldLabel: { fontSize: 11, fontWeight: '700', color: Colors.textMain, marginTop: 2 },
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
    bgChip: { borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: Colors.subtle },
    bgChipActive: { backgroundColor: Colors.criticalText, borderColor: Colors.criticalText },
    bgChipText: { fontSize: 11, fontWeight: '700', color: Colors.textMuted },
    bgChipTextActive: { color: Colors.white },
    saveBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 10, alignItems: 'center', marginTop: 4 },
    saveBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
  });
