import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../../src/store/auth.store';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { ThemeToggleCard } from '../../src/components/ThemeToggle';
import { ChangePasswordCard } from '../../src/components/ChangePasswordCard';

export default function DoctorProfile() {
  const styles = useThemedStyles(createStyles);
  const { user, logout } = useAuthStore();
  const handleLogout = () => Alert.alert('Sign Out', 'Sign out of MedCare?', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign Out', style: 'destructive', onPress: logout },
  ]);
  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.avatarSection}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{user?.name?.charAt(0).toUpperCase() ?? '?'}</Text></View>
          <Text style={styles.name}>Dr. {user?.name}</Text>
          <View style={styles.roleBadge}><Text style={styles.roleText}>⚕️ {user?.specialization ?? 'General Medicine'}</Text></View>
          {user?.doctorCode && <View style={styles.codeBadge}><Text style={styles.codeText}>Code: {user.doctorCode}</Text></View>}
        </View>
        <View style={styles.card}>
          <InfoRow label="Email" value={user?.email ?? '—'} />
          <InfoRow label="Hospital" value={user?.hospital ?? 'Not set'} />
          <InfoRow label="Phone" value={user?.phone ?? 'Not set'} />
        </View>
        <ThemeToggleCard />
        <ChangePasswordCard />
        <TouchableOpacity style={styles.logoutBtn} onPress={handleLogout}>
          <Text style={styles.logoutText}>🚪 Sign Out</Text>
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
  avatar: { width: 88, height: 88, borderRadius: 44, backgroundColor: Colors.blue, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md, ...Shadow.lg },
  avatarText: { fontSize: 40, fontWeight: '800', color: Colors.white },
  name: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  roleBadge: { backgroundColor: Colors.blueLight, paddingHorizontal: Spacing.md, paddingVertical: 4, borderRadius: Radius.full, marginTop: Spacing.sm },
  roleText: { fontSize: FontSize.sm, color: Colors.blueDark, fontWeight: '700' },
  codeBadge: { backgroundColor: Colors.subtle, paddingHorizontal: Spacing.md, paddingVertical: 4, borderRadius: Radius.full, marginTop: Spacing.sm },
  codeText: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '700', letterSpacing: 2 },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border },
  infoLabel: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '600' },
  infoValue: { fontSize: FontSize.sm, color: Colors.textMain, flexShrink: 1, textAlign: 'right' },
  logoutBtn: { backgroundColor: Colors.missedBg, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center', marginTop: Spacing.lg, borderWidth: 1.5, borderColor: Colors.missedBorder },
  logoutText: { color: Colors.missedText, fontSize: FontSize.md, fontWeight: '800' },
});
