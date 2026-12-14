import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ActivityIndicator, Alert } from 'react-native';
import { usePatientAllergies, useAddAllergy, useDeleteAllergy } from '../api/hooks';
import { useAuthStore } from '../store/auth.store';
import { Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../theme';

const SEVERITIES = ['Mild', 'Moderate', 'Severe'] as const;

export function AllergiesSection({ patientUsername }: { patientUsername: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user } = useAuthStore();
  const canDelete = user?.role === 'doctor' || user?.role === 'hospital_admin';

  const { data: allergies = [], isLoading } = usePatientAllergies(patientUsername);
  const addMutation = useAddAllergy();
  const deleteMutation = useDeleteAllergy();

  const [showForm, setShowForm] = useState(false);
  const [allergen, setAllergen] = useState('');
  const [reaction, setReaction] = useState('');
  const [severity, setSeverity] = useState<'Mild' | 'Moderate' | 'Severe'>('Moderate');

  const handleAdd = async () => {
    if (allergen.trim().length < 2) {
      Alert.alert('Allergen required', 'Enter the drug or substance name (e.g., Penicillin, Sulfa, Aspirin).');
      return;
    }
    try {
      await addMutation.mutateAsync({
        patientUsername,
        allergen: allergen.trim(),
        reaction: reaction.trim() || undefined,
        severity,
      });
      setAllergen('');
      setReaction('');
      setSeverity('Moderate');
      setShowForm(false);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not record allergy.';
      Alert.alert('Error', msg);
    }
  };

  const handleRemove = (id: string, name: string) => {
    Alert.alert('Remove Allergy', `Remove "${name}" from known drug allergies?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteMutation.mutateAsync({ patientUsername, id });
          } catch {
            Alert.alert('Error', 'Could not remove allergy.');
          }
        },
      },
    ]);
  };

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.sectionTitle}>🛡️ Known Drug Allergies</Text>
        <TouchableOpacity
          style={styles.addBtn}
          onPress={() => setShowForm((v) => !v)}
          accessibilityRole="button"
          accessibilityLabel="Add drug allergy"
        >
          <Text style={styles.addBtnText}>{showForm ? 'Close' : '+ Add Allergy'}</Text>
        </TouchableOpacity>
      </View>

      {showForm && (
        <View style={styles.formCard}>
          <TextInput
            style={styles.input}
            placeholder="Allergen (e.g. Penicillin, Sulfa, Aspirin)"
            placeholderTextColor={Colors.textLight}
            value={allergen}
            onChangeText={setAllergen}
          />
          <TextInput
            style={styles.input}
            placeholder="Reaction (e.g. Hives, swelling, wheezing)"
            placeholderTextColor={Colors.textLight}
            value={reaction}
            onChangeText={setReaction}
          />
          <View style={styles.sevRow}>
            {SEVERITIES.map((s) => {
              const active = severity === s;
              return (
                <TouchableOpacity
                  key={s}
                  style={[styles.sevChip, active && styles.sevChipActive]}
                  onPress={() => setSeverity(s)}
                >
                  <Text style={[styles.sevChipText, active && styles.sevChipTextActive]}>{s}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <TouchableOpacity
            style={[styles.saveBtn, addMutation.isPending && { opacity: 0.6 }]}
            disabled={addMutation.isPending}
            onPress={() => { void handleAdd(); }}
          >
            {addMutation.isPending
              ? <ActivityIndicator color={Colors.white} />
              : <Text style={styles.saveBtnText}>Save Allergy Record</Text>
            }
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.card}>
        {isLoading ? (
          <ActivityIndicator color={Colors.blue} />
        ) : allergies.length === 0 ? (
          <Text style={styles.emptyText}>No known drug allergies recorded.</Text>
        ) : (
          allergies.map((a) => {
            const sevColors =
              a.severity === 'Severe'
                ? { bg: Colors.criticalBg, text: Colors.criticalText }
                : a.severity === 'Moderate'
                ? { bg: Colors.mediumBg, text: Colors.mediumText }
                : { bg: Colors.lowBg, text: Colors.lowText };
            return (
              <View key={a.id} style={styles.itemRow}>
                <View style={{ flex: 1 }}>
                  <View style={styles.itemTop}>
                    <Text style={styles.itemTitle}>{a.allergen}</Text>
                    <View style={[styles.badge, { backgroundColor: sevColors.bg }]}>
                      <Text style={[styles.badgeText, { color: sevColors.text }]}>
                        {a.severity.toUpperCase()}
                      </Text>
                    </View>
                  </View>
                  {a.reaction ? <Text style={styles.itemMeta}>Reaction: {a.reaction}</Text> : null}
                  {a.recordedBy ? <Text style={styles.itemSub}>Recorded by {a.recordedBy}</Text> : null}
                </View>
                {canDelete && (
                  <TouchableOpacity
                    style={styles.delBtn}
                    onPress={() => handleRemove(a.id, a.allergen)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${a.allergen} allergy`}
                  >
                    <Text style={styles.delBtnText}>✕</Text>
                  </TouchableOpacity>
                )}
              </View>
            );
          })
        )}
      </View>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  container: { marginBottom: Spacing.sm },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.sm, marginBottom: Spacing.sm },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  addBtn: { backgroundColor: Colors.subtle, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6 },
  addBtnText: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.blueDark },
  formCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.sm, borderWidth: 1, borderColor: Colors.border, ...Shadow.sm },
  input: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 10, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.sm },
  sevRow: { flexDirection: 'row', gap: Spacing.xs, marginBottom: Spacing.sm },
  sevChip: { flex: 1, borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingVertical: 7, alignItems: 'center', backgroundColor: Colors.subtle },
  sevChipActive: { backgroundColor: Colors.blue, borderColor: Colors.blue },
  sevChipText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted },
  sevChipTextActive: { color: Colors.white },
  saveBtn: { backgroundColor: Colors.blue, borderRadius: Radius.full, paddingVertical: 11, alignItems: 'center' },
  saveBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.sm },
  emptyText: { fontSize: FontSize.xs, color: Colors.textMuted },
  itemRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, paddingVertical: Spacing.xs, borderBottomWidth: 1, borderBottomColor: Colors.border },
  itemTop: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs, flexWrap: 'wrap' },
  itemTitle: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  badge: { borderRadius: Radius.full, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 10, fontWeight: '800' },
  itemMeta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  itemSub: { fontSize: 10, color: Colors.textLight, marginTop: 1 },
  delBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  delBtnText: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMuted },
});
