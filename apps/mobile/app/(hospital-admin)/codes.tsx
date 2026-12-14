import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  useGenerateDoctorCode, useDoctorCodes,
  useAdminInvitations, useCreateAdminInvitation, useRevokeAdminInvitation,
} from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';

const SPECS = ['Cardiology', 'Geriatrics', 'General Medicine', 'Neurology', 'Orthopedics', 'Psychiatry', 'Pulmonology'];

export default function CodesScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const [tab, setTab] = useState<'doctor' | 'admin'>('doctor');

  // Doctor codes state
  const [hospitalName, setHospitalName] = useState('');
  const [specialization, setSpecialization] = useState('Geriatrics');
  const { data: codes, isLoading, refetch } = useDoctorCodes();
  const generateMutation = useGenerateDoctorCode();

  // Admin invitations state
  const [adminHospital, setAdminHospital] = useState('');
  const [invitedEmail, setInvitedEmail] = useState('');
  const { data: adminInvites, isLoading: loadInvites, refetch: refetchInvites } = useAdminInvitations();
  const createInviteMutation = useCreateAdminInvitation();
  const revokeInviteMutation = useRevokeAdminInvitation();

  const handleGenerateDoctorCode = async () => {
    if (!hospitalName.trim()) { Alert.alert('Error', 'Enter a hospital name.'); return; }
    try {
      const result = await generateMutation.mutateAsync({ hospitalName: hospitalName.trim(), specialization });
      Alert.alert('✅ Code Generated', `Doctor code: ${result.doctorCode?.code}\n\nShare this with the doctor so they can sign up.`);
      void refetch();
    } catch {
      Alert.alert('Error', 'Failed to generate code.');
    }
  };

  const handleCreateAdminInvite = async () => {
    if (!adminHospital.trim()) { Alert.alert('Error', 'Enter a hospital name.'); return; }
    try {
      const result = await createInviteMutation.mutateAsync({
        hospitalName: adminHospital.trim(),
        invitedEmail: invitedEmail.trim() || undefined,
        expiresInDays: 7,
      });
      setInvitedEmail('');
      Alert.alert(
        '✅ Admin Invitation Created',
        `Invite code: ${result.invitation?.code}\n\nValid for 7 days (single-use). Share securely with the new Hospital Admin.`,
      );
      void refetchInvites();
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Failed to create admin invitation.';
      Alert.alert('Error', msg);
    }
  };

  const handleRevokeInvite = (id: string, code: string) => {
    Alert.alert('Revoke Invitation?', `Invalidate unused admin invite code ${code}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Revoke',
        style: 'destructive',
        onPress: async () => {
          try {
            await revokeInviteMutation.mutateAsync(id);
          } catch {
            Alert.alert('Error', 'Could not revoke invitation.');
          }
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>🔑 Access & Invitations</Text>
        <Text style={styles.sub}>Manage doctor codes & hospital admin invitations</Text>
      </View>

      {/* Segmented switcher */}
      <View style={styles.switchBar}>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'doctor' && styles.switchTabActive]}
          onPress={() => setTab('doctor')}
        >
          <Text style={[styles.switchTabText, tab === 'doctor' && styles.switchTabTextActive]}>⚕️ Doctor Codes</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.switchTab, tab === 'admin' && styles.switchTabActive]}
          onPress={() => setTab('admin')}
        >
          <Text style={[styles.switchTabText, tab === 'admin' && styles.switchTabTextActive]}>🏥 Admin Invites</Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {tab === 'doctor' ? (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Generate Doctor Code</Text>
              <Text style={styles.label}>Hospital Name</Text>
              <TextInput style={styles.input} placeholder="e.g. St. Jude Health System" placeholderTextColor={Colors.textLight} value={hospitalName} onChangeText={setHospitalName} />
              <Text style={styles.label}>Specialization</Text>
              <View style={styles.specGrid}>
                {SPECS.map((s) => (
                  <TouchableOpacity key={s} style={[styles.specChip, specialization === s && styles.specChipActive]} onPress={() => setSpecialization(s)}>
                    <Text style={[styles.specText, specialization === s && styles.specTextActive]}>{s}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity style={[styles.genBtn, generateMutation.isPending && styles.genBtnDisabled]} onPress={() => { void handleGenerateDoctorCode(); }} disabled={generateMutation.isPending}>
                {generateMutation.isPending ? <ActivityIndicator color={Colors.white} /> : <Text style={styles.genBtnText}>🔑 Generate Doctor Code</Text>}
              </TouchableOpacity>
            </View>

            <Text style={styles.sectionTitle}>All Doctor Codes</Text>
            {isLoading ? <ActivityIndicator color={Colors.teal} /> : (
              (codes ?? []).length === 0
                ? <View style={styles.emptyCard}><Text style={styles.emptyText}>No codes generated yet</Text></View>
                : (codes as Array<{ id: string; code: string; specialization?: string; hospitalName?: string; isUsed: boolean; usedByDoctorName?: string; createdAt: string }>).map((c) => (
                  <View key={c.id} style={[styles.codeCard, c.isUsed && styles.codeCardUsed]}>
                    <View style={styles.codeLeft}>
                      <Text style={styles.codeValue}>{c.code}</Text>
                      <Text style={styles.codeMeta}>{c.specialization ?? '—'}  •  {c.hospitalName ?? '—'}</Text>
                      {c.usedByDoctorName && <Text style={styles.codeUsedBy}>Used by: Dr. {c.usedByDoctorName}</Text>}
                    </View>
                    <View style={[styles.usedBadge, { backgroundColor: c.isUsed ? Colors.takenBg : Colors.pendingBg }]}>
                      <Text style={[styles.usedBadgeText, { color: c.isUsed ? Colors.takenText : Colors.pendingText }]}>
                        {c.isUsed ? '✓ USED' : '⏳ UNUSED'}
                      </Text>
                    </View>
                  </View>
                ))
            )}
          </>
        ) : (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Invite Hospital Administrator</Text>
              <Text style={styles.label}>Hospital Name *</Text>
              <TextInput style={styles.input} placeholder="e.g. St. Jude Health System" placeholderTextColor={Colors.textLight} value={adminHospital} onChangeText={setAdminHospital} />
              <Text style={styles.label}>Restrict to Email (optional)</Text>
              <TextInput
                style={styles.input}
                placeholder="admin@hospital.org"
                placeholderTextColor={Colors.textLight}
                value={invitedEmail}
                onChangeText={setInvitedEmail}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity style={[styles.genBtn, createInviteMutation.isPending && styles.genBtnDisabled]} onPress={() => { void handleCreateAdminInvite(); }} disabled={createInviteMutation.isPending}>
                {createInviteMutation.isPending ? <ActivityIndicator color={Colors.white} /> : <Text style={styles.genBtnText}>📨 Generate Admin Invite</Text>}
              </TouchableOpacity>
            </View>

            <Text style={styles.sectionTitle}>Admin Invitations</Text>
            {loadInvites ? <ActivityIndicator color={Colors.teal} /> : (
              (adminInvites ?? []).length === 0
                ? <View style={styles.emptyCard}><Text style={styles.emptyText}>No admin invitations yet</Text></View>
                : (adminInvites ?? []).map((inv) => {
                  const badgeStyle = inv.status === 'used'
                    ? { bg: Colors.takenBg, text: Colors.takenText, label: '✓ USED' }
                    : inv.status === 'expired'
                    ? { bg: Colors.missedBg, text: Colors.missedText, label: 'EXPIRED' }
                    : { bg: Colors.pendingBg, text: Colors.pendingText, label: '⏳ ACTIVE' };
                  return (
                    <View key={inv.id} style={[styles.codeCard, inv.status !== 'active' && styles.codeCardUsed]}>
                      <View style={styles.codeLeft}>
                        <Text style={styles.codeValue}>{inv.code}</Text>
                        <Text style={styles.codeMeta}>{inv.hospitalName}{inv.invitedEmail ? ` • ${inv.invitedEmail}` : ''}</Text>
                        <Text style={styles.codeMeta}>Expires: {new Date(inv.expiresAt).toLocaleDateString()}</Text>
                        {inv.usedByName && <Text style={styles.codeUsedBy}>Redeemed by: {inv.usedByName}</Text>}
                      </View>
                      <View style={{ alignItems: 'flex-end', gap: 6 }}>
                        <View style={[styles.usedBadge, { backgroundColor: badgeStyle.bg }]}>
                          <Text style={[styles.usedBadgeText, { color: badgeStyle.text }]}>{badgeStyle.label}</Text>
                        </View>
                        {inv.status === 'active' && (
                          <TouchableOpacity onPress={() => handleRevokeInvite(inv.id, inv.code)}>
                            <Text style={styles.revokeText}>Revoke</Text>
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                  );
                })
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  switchBar: { flexDirection: 'row', gap: Spacing.sm, paddingHorizontal: Spacing.lg, marginBottom: Spacing.sm },
  switchTab: { flex: 1, paddingVertical: 10, borderRadius: Radius.full, alignItems: 'center', backgroundColor: Colors.subtle, borderWidth: 1.5, borderColor: Colors.border },
  switchTabActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  switchTabText: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted },
  switchTabTextActive: { color: Colors.white },
  content: { padding: Spacing.lg, paddingBottom: 40 },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.lg, ...Shadow.md },
  cardTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain, marginBottom: Spacing.md },
  label: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted, marginBottom: 6, marginTop: Spacing.sm },
  input: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 12, fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.xs },
  specGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.md },
  specChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 6, backgroundColor: Colors.subtle },
  specChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  specText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '600' },
  specTextActive: { color: Colors.white },
  genBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 14, alignItems: 'center', marginTop: Spacing.sm, ...Shadow.sm },
  genBtnDisabled: { opacity: 0.6 },
  genBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.md },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain, marginBottom: Spacing.sm },
  codeCard: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.md, marginBottom: Spacing.sm, ...Shadow.sm },
  codeCardUsed: { opacity: 0.65 },
  codeLeft: { flex: 1 },
  codeValue: { fontSize: FontSize.lg, fontWeight: '900', color: Colors.teal, letterSpacing: 3 },
  codeMeta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  codeUsedBy: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2, fontStyle: 'italic' },
  usedBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  usedBadgeText: { fontSize: FontSize.xs, fontWeight: '800' },
  revokeText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.missedText },
  emptyCard: { backgroundColor: Colors.card, borderRadius: Radius.md, padding: Spacing.xl, alignItems: 'center' },
  emptyText: { color: Colors.textMuted },
});
