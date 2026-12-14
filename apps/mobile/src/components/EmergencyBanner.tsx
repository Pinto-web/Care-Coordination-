import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Alert, Linking } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useActiveSos, useAcknowledgeSos, useResolveSos, type SosAlert } from '../api/hooks';
import { alertLocalSos } from '../notifications/push';
import { Colors, Spacing, Radius, FontSize, useTheme, useThemedStyles, type ThemeColors } from '../theme';

function ago(iso: string) {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}

/**
 * Pinned emergency banner for caregivers and doctors. Visible on every tab until the SOS is
 * resolved by a human — an SOS is never auto-resolved. Polls every 10 s as a fallback for
 * environments without remote push (e.g. Expo Go).
 */
export default function EmergencyBanner() {
  const styles = useThemedStyles(createStyles);
  const { data } = useActiveSos();
  const ack = useAcknowledgeSos();
  const resolve = useResolveSos();
  const seen = useRef<Set<string>>(new Set());

  useEffect(() => {
    for (const a of data ?? []) {
      if (!seen.current.has(a.id) && !a.acknowledged) {
        seen.current.add(a.id);
        void alertLocalSos(a.title, a.message);
      }
    }
  }, [data]);

  if (!data || data.length === 0) return null;

  const confirmResolve = (a: SosAlert) =>
    Alert.alert('Resolve SOS?', `Confirm that ${a.elderlyName ?? a.patientUsername} is safe and the emergency is over.`, [
      { text: 'Not yet', style: 'cancel' },
      { text: 'Resolve', style: 'destructive', onPress: () => resolve.mutate({ id: a.id, note: 'Resolved by responder' }) },
    ]);

  return (
    <SafeAreaView edges={['top']} style={styles.container} accessibilityLiveRegion="assertive">
      {data.map((a) => (
        <View key={a.id} style={styles.item}>
          <Text style={styles.title}>🚨 SOS — {a.elderlyName ?? a.patientUsername}</Text>
          <Text style={styles.sub}>
            {ago(a.createdAt)} • {a.acknowledged ? 'Acknowledged — not yet resolved' : 'Needs a response now'}
          </Text>
          {a.locationLat != null && a.locationLng != null && (
            <TouchableOpacity onPress={() => { void Linking.openURL(`geo:${a.locationLat},${a.locationLng}?q=${a.locationLat},${a.locationLng}`); }}>
              <Text style={styles.link}>📍 Open last known location</Text>
            </TouchableOpacity>
          )}
          <View style={styles.row}>
            {!a.acknowledged && (
              <TouchableOpacity style={[styles.btn, styles.btnPrimary]} disabled={ack.isPending} onPress={() => ack.mutate(a.id)} accessibilityRole="button" accessibilityLabel="Acknowledge SOS">
                <Text style={styles.btnPrimaryText}>I'm responding</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={[styles.btn, styles.btnGhost]} disabled={resolve.isPending} onPress={() => confirmResolve(a)} accessibilityRole="button" accessibilityLabel="Resolve SOS">
              <Text style={styles.btnGhostText}>Resolve</Text>
            </TouchableOpacity>
          </View>
        </View>
      ))}
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  container: { backgroundColor: Colors.emergency },
  item: { paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, borderBottomWidth: 1, borderBottomColor: 'rgba(255,255,255,0.22)' },
  title: { color: Colors.white, fontSize: FontSize.lg, fontWeight: '800' },
  sub: { color: 'rgba(255,255,255,0.9)', fontSize: FontSize.xs, marginTop: 2 },
  link: { color: Colors.white, fontSize: FontSize.sm, fontWeight: '700', textDecorationLine: 'underline', marginTop: 4 },
  row: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.sm },
  btn: { borderRadius: Radius.full, paddingVertical: 8, paddingHorizontal: 18 },
  btnPrimary: { backgroundColor: Colors.white },
  btnPrimaryText: { color: Colors.emergency, fontWeight: '800', fontSize: FontSize.sm },
  btnGhost: { borderWidth: 1.5, borderColor: Colors.white },
  btnGhostText: { color: Colors.white, fontWeight: '700', fontSize: FontSize.sm },
});
