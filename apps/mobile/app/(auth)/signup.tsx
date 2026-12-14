import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet,
  ScrollView, KeyboardAvoidingView, Platform, ActivityIndicator, Alert
} from 'react-native';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from 'expo-router';
import { useSignup } from '../../src/api/hooks';
import { extractApiError } from '../../src/utils/errors';
import { useAuthStore } from '../../src/store/auth.store';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';

const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100, 'Name is too long'),
  email: z.string().trim().email('Enter a valid email address'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128, 'Password is too long'),
  role: z.enum(['patient', 'caregiver', 'doctor', 'hospital_admin']),
  doctorCode: z.string().optional(),
  adminInviteCode: z.string().optional(),
}).superRefine((val, ctx) => {
  if (val.role === 'doctor') {
    const code = (val.doctorCode ?? '').trim();
    if (code.length > 0 && code.length !== 6) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['doctorCode'], message: 'Must be exactly 6 characters' });
    }
  }
  if (val.role === 'hospital_admin') {
    const code = (val.adminInviteCode ?? '').trim();
    if (code.length > 0 && (code.length < 4 || code.length > 64)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['adminInviteCode'], message: 'Must be 4–64 characters' });
    }
  }
});
type SignupForm = z.infer<typeof signupSchema>;

const ROLES = [
  { value: 'patient', label: '🧓 Patient', desc: 'Track my medications' },
  { value: 'caregiver', label: '❤️ Caregiver', desc: 'Monitor a loved one' },
  { value: 'doctor', label: '⚕️ Doctor', desc: 'Prescribe & view patients' },
  { value: 'hospital_admin', label: '🏥 Hospital Admin', desc: 'Manage hospital & doctors' },
] as const;

export default function SignupScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { setUser } = useAuthStore();
  const signupMutation = useSignup();

  const { control, handleSubmit, watch, formState: { errors } } = useForm<SignupForm>({
    resolver: zodResolver(signupSchema),
    defaultValues: { name: '', email: '', password: '', role: 'patient', doctorCode: '', adminInviteCode: '' },
  });

  const selectedRole = watch('role');

  const onSubmit = async (data: SignupForm) => {
    try {
      const payload: Record<string, unknown> = { name: data.name, email: data.email, password: data.password, role: data.role };
      if (data.role === 'doctor' && data.doctorCode) payload.doctorCode = data.doctorCode.toUpperCase();
      if (data.role === 'hospital_admin' && data.adminInviteCode?.trim()) payload.adminInviteCode = data.adminInviteCode.trim().toUpperCase();
      const result = await signupMutation.mutateAsync(payload);
      await setUser(result.user, result.accessToken, result.refreshToken);
    } catch (err: unknown) {
      Alert.alert('Sign Up Failed', extractApiError(err, 'Sign up failed. Please try again.'));
    }
  };

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.title}>Create Account</Text>
          <Text style={styles.subtitle}>Join MedCare — Smart Care Coordination</Text>
        </View>

        <View style={styles.card}>
          {/* Role selector */}
          <Text style={styles.sectionLabel}>I am a…</Text>
          <View style={styles.roleGrid}>
            <Controller
              control={control}
              name="role"
              render={({ field: { onChange, value } }) => (
                <>
                  {ROLES.map(r => (
                    <TouchableOpacity
                      key={r.value}
                      style={[styles.roleCard, value === r.value && styles.roleCardActive]}
                      onPress={() => onChange(r.value)}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: value === r.value }}
                    >
                      <Text style={styles.roleEmoji}>{r.label.split(' ')[0]}</Text>
                      <Text style={[styles.roleLabel, value === r.value && styles.roleLabelActive]}>
                        {r.label.split(' ').slice(1).join(' ')}
                      </Text>
                      <Text style={styles.roleDesc}>{r.desc}</Text>
                    </TouchableOpacity>
                  ))}
                </>
              )}
            />
          </View>

          {/* Name */}
          {(['name', 'email', 'password'] as const).map(field => (
            <View key={field} style={styles.fieldGroup}>
              <Text style={styles.label}>{field === 'name' ? 'Full Name' : field === 'email' ? 'Email Address' : 'Password'}</Text>
              <Controller
                control={control}
                name={field}
                render={({ field: { onChange, value, onBlur } }) => (
                  <TextInput
                    style={[styles.input, errors[field] && styles.inputError]}
                    placeholder={field === 'name' ? 'Your full name' : field === 'email' ? 'you@example.com' : 'At least 8 characters'}
                    placeholderTextColor={Colors.textLight}
                    keyboardType={field === 'email' ? 'email-address' : 'default'}
                    autoCapitalize={field === 'name' ? 'words' : 'none'}
                    secureTextEntry={field === 'password'}
                    autoCorrect={false}
                    onChangeText={onChange}
                    onBlur={onBlur}
                    value={value}
                  />
                )}
              />
              {errors[field] && <Text style={styles.errorText}>{errors[field]?.message}</Text>}
            </View>
          ))}

          {/* Doctor code (only for doctor) */}
          {selectedRole === 'doctor' && (
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Doctor Verification Code</Text>
              <Text style={styles.hint}>Obtain this 6-character code from your Hospital Admin</Text>
              <Controller
                control={control}
                name="doctorCode"
                render={({ field: { onChange, value, onBlur } }) => (
                  <TextInput
                    style={[styles.input, styles.codeInput, errors.doctorCode && styles.inputError]}
                    placeholder="ABC123"
                    placeholderTextColor={Colors.textLight}
                    autoCapitalize="characters"
                    maxLength={6}
                    onChangeText={v => onChange(v.toUpperCase())}
                    onBlur={onBlur}
                    value={value}
                  />
                )}
              />
              {errors.doctorCode && <Text style={styles.errorText}>{errors.doctorCode.message}</Text>}
            </View>
          )}

          {/* Admin invitation code (only for hospital_admin) */}
          {selectedRole === 'hospital_admin' && (
            <View style={styles.fieldGroup}>
              <Text style={styles.label}>Admin Invitation Code</Text>
              <Text style={styles.hint}>Required unless setting up the first Hospital Admin account</Text>
              <Controller
                control={control}
                name="adminInviteCode"
                render={({ field: { onChange, value, onBlur } }) => (
                  <TextInput
                    style={[styles.input, styles.codeInput, errors.adminInviteCode && styles.inputError]}
                    placeholder="8-CHAR INVITE CODE"
                    placeholderTextColor={Colors.textLight}
                    autoCapitalize="characters"
                    maxLength={64}
                    onChangeText={v => onChange(v.toUpperCase())}
                    onBlur={onBlur}
                    value={value}
                  />
                )}
              />
              {errors.adminInviteCode && <Text style={styles.errorText}>{errors.adminInviteCode.message}</Text>}
            </View>
          )}

          {/* Submit */}
          <TouchableOpacity
            style={[styles.btn, signupMutation.isPending && styles.btnDisabled]}
            onPress={() => { void handleSubmit(onSubmit)(); }}
            disabled={signupMutation.isPending}
            accessibilityRole="button"
            accessibilityLabel="Create account"
          >
            {signupMutation.isPending ? (
              <ActivityIndicator color={Colors.white} />
            ) : (
              <Text style={styles.btnText}>Create Account →</Text>
            )}
          </TouchableOpacity>

          <View style={styles.switchRow}>
            <Text style={styles.switchText}>Already have an account? </Text>
            <Link href="/(auth)/login" asChild>
              <TouchableOpacity>
                <Text style={styles.switchLink}>Sign in</Text>
              </TouchableOpacity>
            </Link>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  scroll: { flexGrow: 1, padding: Spacing.lg, paddingTop: Spacing.xxl },
  header: { alignItems: 'center', marginBottom: Spacing.xl },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.teal },
  subtitle: { fontSize: FontSize.sm, color: Colors.textMuted, marginTop: 4 },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.xl, ...Shadow.lg },
  sectionLabel: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMuted, marginBottom: Spacing.sm },
  roleGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.sm, marginBottom: Spacing.lg },
  roleCard: {
    flex: 1, minWidth: '45%', borderWidth: 1.5, borderColor: Colors.border,
    borderRadius: Radius.md, padding: Spacing.md, alignItems: 'center',
    backgroundColor: Colors.subtle,
  },
  roleCardActive: { borderColor: Colors.teal, backgroundColor: Colors.tealLight },
  roleEmoji: { fontSize: 24, marginBottom: 4 },
  roleLabel: { fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  roleLabelActive: { color: Colors.tealDark },
  roleDesc: { fontSize: FontSize.xs, color: Colors.textMuted, textAlign: 'center', marginTop: 2 },
  fieldGroup: { marginBottom: Spacing.md },
  label: { fontSize: FontSize.sm, fontWeight: '600', color: Colors.textMuted, marginBottom: 6 },
  hint: { fontSize: FontSize.xs, color: Colors.textLight, marginBottom: 6 },
  input: {
    borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md,
    paddingHorizontal: Spacing.md, paddingVertical: 14,
    fontSize: FontSize.md, color: Colors.textMain, backgroundColor: Colors.subtle,
  },
  inputError: { borderColor: Colors.missedText },
  codeInput: { letterSpacing: 4, fontWeight: '700', textAlign: 'center' },
  errorText: { color: Colors.missedText, fontSize: FontSize.xs, marginTop: 4 },
  btn: {
    backgroundColor: Colors.teal, borderRadius: Radius.full,
    paddingVertical: 16, alignItems: 'center', marginTop: Spacing.md, ...Shadow.md,
  },
  btnDisabled: { opacity: 0.6 },
  btnText: { color: Colors.white, fontSize: FontSize.md, fontWeight: '700' },
  switchRow: { flexDirection: 'row', justifyContent: 'center', marginTop: Spacing.lg },
  switchText: { color: Colors.textMuted, fontSize: FontSize.sm },
  switchLink: { color: Colors.teal, fontWeight: '700', fontSize: FontSize.sm },
});
