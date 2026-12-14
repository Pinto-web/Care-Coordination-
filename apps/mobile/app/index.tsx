import React from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { useTheme } from '../src/theme';

/**
 * Root landing route (`/`). Eliminates Expo Router's 4-way index collision across
 * `(patient)`, `(caregiver)`, `(doctor)`, and `(hospital-admin)` while RootLayoutNav
 * hydrates auth state and redirects to the authenticated role group or login.
 */
export default function IndexScreen() {
  const { colors } = useTheme();
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ActivityIndicator size="large" color={colors.teal} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
