import React from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, Switch } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../../src/store/auth.store';
import { useNotificationPreferences, useUpdateNotificationPreferences } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';
import { ThemeToggleCard } from '../../src/components/ThemeToggle';
import { ChangePasswordCard } from '../../src/components/ChangePasswordCard';

const DIGEST_INTERVALS = [15, 30, 60, 120] as const;
const QUIET_WINDOWS = [
  { label: '10 PM – 7 AM', start: 22, end: 7 },
  { label: '11 PM – 6 AM', start: 23, end: 6 },
  { label: '9 PM – 8 AM', start: 21, end: 8 },
] as const;

export default function CaregiverProfile() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { user, logout } = useAuthStore();
  const { data: prefs } = useNotificationPreferences();
  const updatePrefs = useUpdateNotificationPreferences();
  const handleLogout = () => Alert.alert('Sign Out', 'Sign out of MedCare?', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign Out', style: 'destructive', onPress: logout },
  ]);
  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.avatarSection}>
          <View style={styles.avatar}><Text style={styles.avatarText}>{user?.name?.charAt(0).toUpperCase() ?? '?'}</Text></View>
          <Text style={styles.name}>{user?.name}</Text>
          <View style={styles.roleBadge}><Text style={styles.roleText}>❤️ Caregiver</Text></View>
        </View>
        <View style={styles.card}>
          <InfoRow label="Email" value={user?.email ?? '—'} />
          <InfoRow label="Relationship" value={(user as unknown as { relationshipToElderly?: string })?.relationshipToElderly ?? 'Not set'} />
          <InfoRow label="Phone" value={user?.phone ?? 'Not set'} />
        </View>

        {/* Quiet Hours & Digest Schedule */}
        <View style={styles.card}>
          <View style={styles.prefHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.prefTitle}>🌙 Quiet Hours & Digest Schedule</Text>
              <Text style={styles.prefSub}>Pause routine LOW/MEDIUM digests overnight. HIGH, CRITICAL & SOS always bypass.</Text>
            </View>
            <Switch
              value={prefs?.quietHoursEnabled ?? false}
              disabled={updatePrefs.isPending}
              onValueChange={(val) =>
                updatePrefs.mutate(
                  { quietHoursEnabled: val },
                  { onError: () => Alert.alert('Error', 'Could not update quiet hours preference.') },
                )
              }
              trackColor={{ false: Colors.border, true: Colors.indigo }}
              thumbColor={Colors.white}
            />
          </View>
          {prefs?.quietHoursEnabled && (
            <View style={styles.chipRow}>
              {QUIET_WINDOWS.map((w) => {
                const active = prefs.quietHoursStart === w.start && prefs.quietHoursEnd === w.end;
                return (
                  <TouchableOpacity
                    key={w.label}
                    style={[styles.chip, active && styles.chipActive, updatePrefs.isPending && { opacity: 0.6 }]}
                    disabled={updatePrefs.isPending}
                    onPress={() =>
                      updatePrefs.mutate(
                        { quietHoursStart: w.start, quietHoursEnd: w.end },
                        { onError: () => Alert.alert('Error', 'Could not update quiet hours window.') },
                      )
                    }
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{w.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
          <Text style={styles.subLabel}>Digest Batch Interval</Text>
          <View style={styles.chipRow}>
            {DIGEST_INTERVALS.map((mins) => {
              const active = (prefs?.digestIntervalMinutes ?? 30) === mins;
              return (
                <TouchableOpacity
                  key={mins}
                  style={[styles.chip, active && styles.chipActive, updatePrefs.isPending && { opacity: 0.6 }]}
                  disabled={updatePrefs.isPending}
                  onPress={() =>
                    updatePrefs.mutate(
                      { digestIntervalMinutes: mins },
                      { onError: () => Alert.alert('Error', 'Could not update digest interval.') },
                    )
                  }
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{mins}m</Text>
                </TouchableOpacity>
              );
            })}
          </View>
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
  avatar: { width: 88, height: 88, borderRadius: 44, backgroundColor: Colors.indigo, alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md, ...Shadow.lg },
  avatarText: { fontSize: 40, fontWeight: '800', color: Colors.white },
  name: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  roleBadge: { backgroundColor: Colors.indigoLight, paddingHorizontal: Spacing.md, paddingVertical: 4, borderRadius: Radius.full, marginTop: Spacing.sm },
  roleText: { fontSize: FontSize.sm, color: Colors.indigoDark, fontWeight: '700' },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
  infoRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: Colors.border },
  infoLabel: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '600' },
  infoValue: { fontSize: FontSize.sm, color: Colors.textMain, flexShrink: 1, textAlign: 'right' },
  prefHeader: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  prefTitle: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  prefSub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  subLabel: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted, marginTop: Spacing.sm, marginBottom: Spacing.xs },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginTop: Spacing.xs },
  chip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: Colors.subtle },
  chipActive: { backgroundColor: Colors.indigo, borderColor: Colors.indigo },
  chipText: { fontSize: FontSize.xs, fontWeight: '700', color: Colors.textMuted },
  chipTextActive: { color: Colors.white },
  logoutBtn: { backgroundColor: Colors.missedBg, borderRadius: Radius.full, paddingVertical: 16, alignItems: 'center', marginTop: Spacing.lg, borderWidth: 1.5, borderColor: Colors.missedBorder },
  logoutText: { color: Colors.missedText, fontSize: FontSize.md, fontWeight: '800' },
});
