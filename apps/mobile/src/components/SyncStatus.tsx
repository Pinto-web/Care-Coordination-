import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { subscribeQueue, pendingCount } from '../offline/queue';
import { useAuthStore } from '../store/auth.store';
import { Colors, Spacing, Radius, FontSize, useTheme, useThemedStyles, type ThemeColors } from '../theme';

/** Shows how many actions are waiting to sync (hidden when none). */
export default function SyncStatus() {
  const styles = useThemedStyles(createStyles);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const [pending, setPending] = useState(0);

  useEffect(() => {
    void pendingCount(userId).then(setPending);
    return subscribeQueue((e) => { if (e.type === 'changed') void pendingCount(userId).then(setPending); });
  }, [userId]);

  if (pending === 0) return null;
  return (
    <View style={styles.bar} accessibilityLiveRegion="polite">
      <Text style={styles.text}>⏳ {pending} {pending === 1 ? 'action' : 'actions'} waiting to sync — will send when you're back online</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  bar: { backgroundColor: Colors.pendingBg, borderRadius: Radius.md, padding: Spacing.sm, marginBottom: Spacing.md, borderWidth: 1, borderColor: Colors.pendingBorder },
  text: { color: Colors.pendingText, fontSize: FontSize.sm, fontWeight: '600', textAlign: 'center' },
});
