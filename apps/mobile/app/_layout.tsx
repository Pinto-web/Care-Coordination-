import { useEffect } from 'react';
import { Platform, View } from 'react-native';
import { Stack, useRouter, useSegments } from 'expo-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import { useAuthStore } from '../src/store/auth.store';
import { queryClient } from '../src/api/queryClient';
import { setUnauthorizedHandler } from '../src/api/client';
import { useTheme, useThemeStore } from '../src/theme';
import AppBootstrap from '../src/notifications/AppBootstrap';

function RootLayoutNav() {
  const { user, isLoading, loadFromStorage } = useAuthStore();
  const { colors, isDark } = useTheme();
  const router = useRouter();
  const segments = useSegments();

  // Load persisted auth & theme on mount and wire 401 refresh failure → logout
  useEffect(() => {
    setUnauthorizedHandler(() => useAuthStore.getState().logout());
    void useThemeStore.getState().loadTheme();
    void loadFromStorage();
  }, []);

  // Redirect based on auth state and role
  useEffect(() => {
    if (isLoading) return;

    const inAuthGroup = segments[0] === '(auth)';

    if (!user && !inAuthGroup) {
      router.replace('/(auth)/login');
    } else if (user) {
      const roleGroups: Record<string, { group: string; route: string }> = {
        patient: { group: '(patient)', route: '/(patient)/' },
        caregiver: { group: '(caregiver)', route: '/(caregiver)/' },
        doctor: { group: '(doctor)', route: '/(doctor)/' },
        hospital_admin: { group: '(hospital-admin)', route: '/(hospital-admin)/' },
      };
      const expected = roleGroups[user.role];
      if (expected && segments[0] !== expected.group) {
        router.replace(expected.route as never);
      }
    }
  }, [user, isLoading, segments]);

  const stackTree = (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.background } }}>
      <Stack.Screen name="index" />
      <Stack.Screen name="(auth)" />
      <Stack.Screen name="(patient)" />
      <Stack.Screen name="(caregiver)" />
      <Stack.Screen name="(doctor)" />
      <Stack.Screen name="(hospital-admin)" />
    </Stack>
  );

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <AppBootstrap />
      {Platform.OS === 'web' ? (
        <View style={{ flex: 1, backgroundColor: colors.subtle, alignItems: 'center' }}>
          <View style={{ flex: 1, width: '100%', maxWidth: 960, backgroundColor: colors.background }}>
            {stackTree}
          </View>
        </View>
      ) : (
        stackTree
      )}
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <RootLayoutNav />
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
