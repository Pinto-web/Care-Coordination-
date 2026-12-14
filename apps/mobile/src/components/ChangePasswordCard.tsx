import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, Alert, ActivityIndicator } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { useChangePassword } from '../api/hooks';
import { Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../theme';

export function ChangePasswordCard() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const changePw = useChangePassword();

  const [expanded, setExpanded] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const submit = async () => {
    if (!currentPassword || newPassword.length < 8) {
      Alert.alert('Invalid Password', 'Enter your current password and a new password of at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('Mismatch', 'New password and confirmation do not match.');
      return;
    }
    try {
      const res = await changePw.mutateAsync({ currentPassword, newPassword });
      await SecureStore.setItemAsync('access_token', res.accessToken);
      await SecureStore.setItemAsync('refresh_token', res.refreshToken);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setExpanded(false);
      Alert.alert('✅ Password Updated', res.message);
    } catch (err) {
      const msg = (err as { response?: { data?: { error?: string } } })?.response?.data?.error ?? 'Could not update password.';
      Alert.alert('Error', msg);
    }
  };

  return (
    <View style={styles.card}>
      <TouchableOpacity style={styles.headerRow} onPress={() => setExpanded((v) => !v)} accessibilityRole="button">
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>🔐 Account Security</Text>
          <Text style={styles.sub}>Change your password and sign out other devices</Text>
        </View>
        <Text style={styles.chevron}>{expanded ? '▲' : '▼'}</Text>
      </TouchableOpacity>

      {expanded && (
        <View style={styles.form}>
          <TextInput
            style={styles.input}
            placeholder="Current password"
            placeholderTextColor={Colors.textLight}
            secureTextEntry
            value={currentPassword}
            onChangeText={setCurrentPassword}
          />
          <TextInput
            style={styles.input}
            placeholder="New password (min 8 chars)"
            placeholderTextColor={Colors.textLight}
            secureTextEntry
            value={newPassword}
            onChangeText={setNewPassword}
          />
          <TextInput
            style={styles.input}
            placeholder="Confirm new password"
            placeholderTextColor={Colors.textLight}
            secureTextEntry
            value={confirmPassword}
            onChangeText={setConfirmPassword}
          />
          <TouchableOpacity
            style={[styles.btn, changePw.isPending && { opacity: 0.6 }]}
            disabled={changePw.isPending}
            onPress={() => { void submit(); }}
          >
            {changePw.isPending
              ? <ActivityIndicator color={Colors.white} />
              : <Text style={styles.btnText}>Update Password</Text>}
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.md, ...Shadow.sm },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  title: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  chevron: { fontSize: FontSize.sm, color: Colors.textMuted, fontWeight: '700' },
  form: { marginTop: Spacing.md, gap: Spacing.sm },
  input: {
    borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md,
    paddingHorizontal: Spacing.md, paddingVertical: 11, fontSize: FontSize.sm,
    color: Colors.textMain, backgroundColor: Colors.subtle,
  },
  btn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', marginTop: Spacing.xs },
  btnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.sm },
});
