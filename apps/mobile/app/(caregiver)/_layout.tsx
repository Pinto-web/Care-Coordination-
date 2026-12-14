import { Tabs } from 'expo-router';
import { Text, View } from 'react-native';
import { useTheme } from '../../src/theme';
import EmergencyBanner from '../../src/components/EmergencyBanner';

export default function CaregiverLayout() {
  const { colors } = useTheme();
  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <EmergencyBanner />
      <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.indigoDark, tabBarInactiveTintColor: colors.textLight, tabBarStyle: { backgroundColor: colors.card, borderTopColor: colors.border, paddingBottom: 8, paddingTop: 6, height: 64 }, tabBarLabelStyle: { fontSize: 11, fontWeight: '600' } }}>
        <Tabs.Screen name="index" options={{ title: 'Dashboard', tabBarIcon: ({ focused }) => <Text style={{ fontSize: 22, opacity: focused ? 1 : 0.5 }}>📋</Text> }} />
        <Tabs.Screen name="alerts" options={{ title: 'Alerts', tabBarIcon: ({ focused }) => <Text style={{ fontSize: 22, opacity: focused ? 1 : 0.5 }}>🔔</Text> }} />
        <Tabs.Screen name="risk" options={{ title: 'Risk', tabBarIcon: ({ focused }) => <Text style={{ fontSize: 22, opacity: focused ? 1 : 0.5 }}>⚠️</Text> }} />
        <Tabs.Screen name="profile" options={{ title: 'Profile', tabBarIcon: ({ focused }) => <Text style={{ fontSize: 22, opacity: focused ? 1 : 0.5 }}>👤</Text> }} />
        <Tabs.Screen name="patient/[patientUsername]" options={{ href: null }} />
      </Tabs>
    </View>
  );
}
