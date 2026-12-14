import { Tabs } from 'expo-router';
import { Text } from 'react-native';
import { useTheme } from '../../src/theme';
import { useT } from '../../src/i18n';

export default function PatientTabLayout() {
  const { t } = useT();
  const { colors } = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.tealDark,
        tabBarInactiveTintColor: colors.textLight,
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          paddingBottom: 8,
          paddingTop: 6,
          height: 68,
        },
        tabBarLabelStyle: { fontSize: 12, fontWeight: '700' },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('tabHome'), tabBarIcon: ({ focused }) => <TabIcon emoji="🏠" active={focused} /> }} />
      <Tabs.Screen name="medications" options={{ title: t('tabMeds'), tabBarIcon: ({ focused }) => <TabIcon emoji="💊" active={focused} /> }} />
      <Tabs.Screen name="adherence" options={{ title: t('tabAdherence'), tabBarIcon: ({ focused }) => <TabIcon emoji="📊" active={focused} /> }} />
      <Tabs.Screen name="wellness" options={{ title: t('tabWellness'), tabBarIcon: ({ focused }) => <TabIcon emoji="💚" active={focused} /> }} />
      <Tabs.Screen name="profile" options={{ title: t('tabProfile'), tabBarIcon: ({ focused }) => <TabIcon emoji="👤" active={focused} /> }} />
    </Tabs>
  );
}

function TabIcon({ emoji, active }: { emoji: string; active: boolean }) {
  return <Text style={{ fontSize: 24, opacity: active ? 1 : 0.5 }}>{emoji}</Text>;
}
