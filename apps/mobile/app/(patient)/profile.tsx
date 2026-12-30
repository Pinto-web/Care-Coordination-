import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../../src/store/auth.store';
import { useMe, useHospitals, useDoctors, useSelectDoctor, useUpdateTimezone } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { useT } from '../../src/i18n';
import { ThemeToggleCard } from '../../src/components/ThemeToggle';
import { ChangePasswordCard } from '../../src/components/ChangePasswordCard';
import { RecordsSection } from '../../src/components/RecordsSection';
import { AllergiesSection } from '../../src/components/AllergiesSection';
import { MedicalIdCard } from '../../src/components/MedicalIdCard';

type HospitalItem = { id: string; name: string; city?: string };
type DoctorItem = { id: string; name: string; email: string; specialization?: string; hospital?: string };

const COMMON_TIMEZONES = [
  { label: 'India (IST)', tz: 'Asia/Kolkata' },
  { label: 'UAE (GST)', tz: 'Asia/Dubai' },
  { label: 'UK (GMT/BST)', tz: 'Europe/London' },
  { label: 'US East (EST)', tz: 'America/New_York' },
  { label: 'Singapore (SGT)', tz: 'Asia/Singapore' },
];

export default function PatientProfileScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user, logout } = useAuthStore();
  const { t, lang, setLang } = useT();
  const { data: me } = useMe();
  const profile = me ?? user;

  const [showPicker, setShowPicker] = useState(false);
  const [selectedHospital, setSelectedHospital] = useState<string>('All');
  const { data: hospitals } = useHospitals();
  const { data: doctors, isLoading: loadingDoctors } = useDoctors(selectedHospital === 'All' ? undefined : selectedHospital);
  const selectDoctor = useSelectDoctor();
  const updateTimezone = useUpdateTimezone();

  const handleSelectTimezone = async (tz: string) => {
    try {
      await updateTimezone.mutateAsync(tz);
      Alert.alert('✅ Timezone Updated', `Local timezone set to ${tz}.`);
    } catch {
      Alert.alert('Error', 'Could not update timezone.');
    }
  };

  const handleSelectDoctor = async (doc: DoctorItem) => {
    try {
      await selectDoctor.mutateAsync({
        patientUsername: profile?.patientUsername,
        email: profile?.email,
        hospital: doc.hospital ?? 'General Hospital',
        doctorEmail: doc.email,
        doctorName: doc.name,
      });
      setShowPicker(false);
      Alert.alert('✅ Doctor Assigned', `Dr. ${doc.name} has been added to your care team.`);
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not assign doctor.';
      Alert.alert('Error', msg);
    }
  };

  const handleLogout = () => {
    Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign Out', style: 'destructive', onPress: logout },
    ]);
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Avatar */}
        <View style={styles.avatarSection}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>{profile?.name?.charAt(0).toUpperCase() ?? '?'}</Text>
          </View>
          <Text style={styles.name}>{profile?.name}</Text>
          <Text style={styles.role}>Patient</Text>
          {profile?.patientUsername && (
            <View style={styles.usernameBadge}>
              <Text style={styles.usernameText}>@{profile.patientUsername}</Text>
            </View>
          )}
        </View>

        {/* Info Cards */}
        <View style={styles.card}>
          <InfoRow label="Email" value={profile?.email ?? '—'} />
          <InfoRow label="Phone" value={profile?.phone ?? 'Not set'} />
          <InfoRow label="Assigned Doctor" value={profile?.assignedDoctorName ? `Dr. ${profile.assignedDoctorName}` : 'None assigned'} />
          <InfoRow label={t('timezoneTitle')} value={profile?.timezone ?? 'Asia/Kolkata'} />
        </View>

        {/* Phase 22 — Emergency Medical ID (ICE Card) */}
        {profile?.patientUsername ? <MedicalIdCard patientUsername={profile.patientUsername} editable /> : null}

        {/* Appearance (Light / Dark / System) */}
        <ThemeToggleCard />

        {/* Language Toggle Card */}
        <View style={styles.card}>
          <Text style={styles.doctorTitle}>🌐 {t('languageTitle')}</Text>
          <Text style={styles.doctorSub}>{t('languageSub')}</Text>
          <View style={{ flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm }}>
            <TouchableOpacity
              style={[styles.filterChip, lang === 'en' && styles.filterChipActive, { flex: 1, alignItems: 'center', paddingVertical: 10 }]}
              onPress={() => { void setLang('en'); }}
            >
              <Text style={[styles.filterChipText, lang === 'en' && styles.filterChipTextActive]}>English</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.filterChip, lang === 'ml' && styles.filterChipActive, { flex: 1, alignItems: 'center', paddingVertical: 10 }]}
              onPress={() => { void setLang('ml'); }}
            >
              <Text style={[styles.filterChipText, lang === 'ml' && styles.filterChipTextActive]}>മലയാളം</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* Timezone Selector Card */}
        <View style={styles.card}>
          <Text style={styles.doctorTitle}>🕒 {t('timezoneTitle')}</Text>
          <Text style={styles.doctorSub}>{t('timezoneSub')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.sm }}>
            {COMMON_TIMEZONES.map((z) => {
              const active = (profile?.timezone ?? 'Asia/Kolkata') === z.tz;
              return (
                <TouchableOpacity
                  key={z.tz}
                  style={[styles.filterChip, active && styles.filterChipActive]}
                  disabled={active || updateTimezone.isPending}
                  onPress={() => { void handleSelectTimezone(z.tz); }}
                >
                  <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>{z.label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </View>

        {/* Select / Change Doctor */}
        <View style={styles.card}>
          <View style={styles.doctorHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.doctorTitle}>⚕️ {t('careTeamDoctor')}</Text>
              <Text style={styles.doctorSub}>
                {profile?.assignedDoctorName
                  ? `Primary: Dr. ${profile.assignedDoctorName}`
                  : 'Assign a doctor so they can monitor your care and receive SOS alerts'}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.toggleBtn}
              onPress={() => setShowPicker((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel={showPicker ? 'Close doctor picker' : 'Choose a doctor'}
            >
              <Text style={styles.toggleBtnText}>{showPicker ? 'Close' : profile?.assignedDoctorName ? 'Change' : 'Choose'}</Text>
            </TouchableOpacity>
          </View>

          {showPicker && (
            <View style={{ marginTop: Spacing.md }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: Spacing.sm }}>
                {['All', ...((hospitals as HospitalItem[] | undefined) ?? []).map((h) => h.name)].map((hName) => {
                  const active = selectedHospital === hName;
                  return (
                    <TouchableOpacity
                      key={hName}
                      style={[styles.filterChip, active && styles.filterChipActive]}
                      onPress={() => setSelectedHospital(hName)}
                    >
                      <Text style={[styles.filterChipText, active && styles.filterChipTextActive]}>{hName}</Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {loadingDoctors ? (
                <ActivityIndicator color={Colors.teal} style={{ marginVertical: Spacing.md }} />
              ) : ((doctors as DoctorItem[] | undefined) ?? []).length === 0 ? (
                <Text style={styles.emptyDoctors}>No doctors registered for this hospital yet.</Text>
              ) : (
                ((doctors as DoctorItem[] | undefined) ?? []).map((doc) => {
                  const isAssigned = profile?.assignedDoctorEmail?.toLowerCase() === doc.email.toLowerCase();
                  return (
                    <View key={doc.id} style={styles.docRow}>
                      <View style={{ flex: 1 }}>
                        <Text style={styles.docName}>Dr. {doc.name}</Text>
                        <Text style={styles.docMeta}>
                          {doc.specialization ?? 'General Medicine'} • {doc.hospital ?? 'General Hospital'}
                        </Text>
                      </View>
                      <TouchableOpacity
                        style={[styles.assignBtn, isAssigned && styles.assignBtnDone]}
                        disabled={isAssigned || selectDoctor.isPending}
                        onPress={() => { void handleSelectDoctor(doc); }}
                      >
                        <Text style={[styles.assignBtnText, isAssigned && styles.assignBtnTextDone]}>
                          {isAssigned ? '✓ Assigned' : 'Select'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  );
                })
              )}
            </View>
          )}
        </View>

        {/* Known Drug Allergies */}
        {profile?.patientUsername ? (
          <AllergiesSection patientUsername={profile.patientUsername} />
        ) : null}

        {/* Disease Details */}
        {(profile?.diseaseDetails as Array<{ diseaseName: string; severity: string }> | undefined)?.length ? (
          <>
            <Text style={styles.sectionTitle}>Medical History</Text>
            <View style={styles.card}>
              {(profile?.diseaseDetails as Array<{ diseaseName: string; severity: string }>).map((d, i) => (
                <InfoRow key={i} label={d.diseaseName} value={d.severity} />
              ))}
            </View>
          </>
        ) : null}

        {/* Appointments & Saved Lab/Prescription Records */}
        {profile?.patientUsername ? (
          <RecordsSection patientUsername={profile.patientUsername} canEdit />
        ) : null}

        {/* Account Security */}
        <ChangePasswordCard />

        {/* Sign Out */}
        <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout} accessibilityRole="button" accessibilityLabel="Sign out">
          <Text style={styles.logoutText}>🚪 {t('signOut')}</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.infoRow}>
      <Text style={styles.infoLabel}>{label}</Text>
      <Text style={styles.infoValue}>{value}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  content: { padding: Spacing.lg, paddingBottom: 40 },
  avatarSection: { alignItems: 'center', marginBottom: Spacing.xl },
  avatar: { width: 88, height: 88, borderRadius: 44, backgroundColor: Colors.teal, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md, ...Shadow.lg },
  avatarText: { fontSize: 40, fontWeight: '800', color: Colors.white },
  name: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  role: { fontSize: FontSize.md, color: Colors.textMuted, marginTop: 2 },
  usernameBadge: { backgroundColor: Colors.tealLight, paddingHorizontal: Spacing.md, paddingVertical: 4, borderRadius: Radius.full, marginTop: Spacing.sm },
  usernameText: { fontSize: FontSize.sm, color: Colors.tealDark, fontWeight: '700' },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain, marginBottom: Spacing.sm },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border },
  infoLabel: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '600' },
  infoValue: { fontSize: FontSize.sm, color: Colors.textMain, flexShrink: 1, textAlign: 'right', marginLeft: Spacing.sm },
  doctorHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  doctorTitle: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  doctorSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  toggleBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingHorizontal: Spacing.md, paddingVertical: 8 },
  toggleBtnText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.xs },
  filterChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6, marginRight: Spacing.xs, backgroundColor: Colors.subtle },
  filterChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  filterChipText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '600' },
  filterChipTextActive: { color: Colors.white },
  emptyDoctors: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center', paddingVertical: Spacing.md },
  docRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: Spacing.sm, borderTopWidth: 1, borderTopColor: Colors.border, gap: Spacing.sm },
  docName: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  docMeta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  assignBtn: { backgroundColor: Colors.indigo, borderRadius: Radius.full, paddingHorizontal: 14, paddingVertical: 7 },
  assignBtnDone: { backgroundColor: Colors.takenBg },
  assignBtnText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.xs },
  assignBtnTextDone: { color: Colors.takenText },
  logoutBtn: { backgroundColor: Colors.missedBg, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center', marginTop: Spacing.lg, borderWidth: 1.5, borderColor: Colors.missedBorder },
  logoutText: { color: Colors.missedText, fontSize: FontSize.md, fontWeight: '800' },
});
