import React, { useState } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, Alert, Linking, Platform,
} from 'react-native';
import * as Location from 'expo-location';
import { useSafeLocations, useShareSafeLocation } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

const SAFE_PRESETS = [
  { emoji: '🏠', label: 'Arrived Home Safely' },
  { emoji: '🏥', label: 'At Clinic / Doctor' },
  { emoji: '🚶', label: 'Out for a Walk' },
] as const;

async function getBestEffortCoords(): Promise<{ latitude: number; longitude: number; accuracyMeters?: number } | null> {
  try {
    if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.geolocation) {
      return await new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(
          (pos) =>
            resolve({
              latitude: pos.coords.latitude,
              longitude: pos.coords.longitude,
              accuracyMeters: pos.coords.accuracy,
            }),
          () => resolve(null),
          { timeout: 5000, maximumAge: 60_000 },
        );
      });
    }
    const perm = await Location.requestForegroundPermissionsAsync();
    if (perm.status !== 'granted') return null;
    const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
    return {
      latitude: loc.coords.latitude,
      longitude: loc.coords.longitude,
      accuracyMeters: loc.coords.accuracy ?? undefined,
    };
  } catch {
    return null;
  }
}

export function PatientSafeArrivalCard({ patientUsername }: { patientUsername: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const shareMutation = useShareSafeLocation();
  const [sendingLabel, setSendingLabel] = useState<string | null>(null);

  const share = async (label: string) => {
    setSendingLabel(label);
    try {
      const coords = await getBestEffortCoords();
      await shareMutation.mutateAsync({
        patientUsername,
        label,
        latitude: coords?.latitude ?? null,
        longitude: coords?.longitude ?? null,
        accuracyMeters: coords?.accuracyMeters ?? null,
      });
      Alert.alert(
        '📍 Safe Arrival Shared',
        coords
          ? `Sent "${label}" with your location to your family caregivers.`
          : `Sent "${label}" to your family caregivers.`,
      );
    } catch {
      Alert.alert('Error', 'Could not share safe arrival check-in.');
    } finally {
      setSendingLabel(null);
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>📍 Share Safe Arrival (Non-Emergency)</Text>
      <Text style={styles.sub}>Let family know you arrived safely with 1 calm tap</Text>
      <View style={styles.presetRow}>
        {SAFE_PRESETS.map((p) => {
          const busy = sendingLabel === p.label;
          return (
            <TouchableOpacity
              key={p.label}
              style={[styles.presetBtn, sendingLabel !== null && { opacity: 0.65 }]}
              disabled={sendingLabel !== null}
              onPress={() => { void share(p.label); }}
              accessibilityRole="button"
              accessibilityLabel={`Share ${p.label}`}
            >
              {busy ? (
                <ActivityIndicator color={Colors.tealDark} size="small" />
              ) : (
                <Text style={styles.presetText}>
                  {p.emoji} {p.label}
                </Text>
              )}
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

export function CaregiverSafeLocationBanner({ patientUsername }: { patientUsername: string }) {
  const styles = useThemedStyles(createStyles);
  const { data: checkins = [] } = useSafeLocations(patientUsername);
  const latest = checkins[0];
  if (!latest) return null;

  const hasCoords = typeof latest.latitude === 'number' && typeof latest.longitude === 'number';
  const openMap = () => {
    if (!hasCoords) return;
    const url = `https://www.google.com/maps/search/?api=1&query=${latest.latitude},${latest.longitude}`;
    void Linking.openURL(url).catch(() => {
      Alert.alert('Coordinates', `${latest.latitude?.toFixed(5)}, ${latest.longitude?.toFixed(5)}`);
    });
  };

  return (
    <View style={styles.banner}>
      <View style={{ flex: 1 }}>
        <Text style={styles.bannerTitle}>📍 {latest.label}</Text>
        <Text style={styles.bannerSub}>
          Shared {new Date(latest.createdAt).toLocaleString()}
          {latest.note ? ` • ${latest.note}` : ''}
        </Text>
      </View>
      {hasCoords && (
        <TouchableOpacity style={styles.mapBtn} onPress={openMap}>
          <Text style={styles.mapBtnText}>Open Map</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    card: {
      backgroundColor: Colors.card,
      borderRadius: Radius.lg,
      borderWidth: 1,
      borderColor: Colors.border,
      borderLeftWidth: 4,
      borderLeftColor: Colors.teal,
      padding: Spacing.md,
      marginBottom: Spacing.md,
      gap: 6,
      ...Shadow.sm,
    },
    title: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 11, color: Colors.textMuted },
    presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    presetBtn: {
      backgroundColor: Colors.tealLight,
      borderWidth: 1,
      borderColor: Colors.teal,
      borderRadius: Radius.full,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    presetText: { fontSize: 12, fontWeight: '800', color: Colors.tealDark },
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      backgroundColor: Colors.tealLight,
      borderRadius: Radius.md,
      borderWidth: 1,
      borderColor: Colors.teal,
      padding: Spacing.md,
      marginBottom: Spacing.md,
    },
    bannerTitle: { fontSize: FontSize.xs, fontWeight: '800', color: Colors.tealDark },
    bannerSub: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    mapBtn: {
      backgroundColor: Colors.teal,
      paddingHorizontal: 11,
      paddingVertical: 6,
      borderRadius: Radius.full,
    },
    mapBtnText: { color: Colors.white, fontSize: 11, fontWeight: '800' },
  });
