import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { useCaregiverRefillList, useQuickRestockMedication, type RefillShoppingItem } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

export function RefillShoppingCard() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data, isLoading } = useCaregiverRefillList(true);
  const restockMutation = useQuickRestockMedication();
  const [busyId, setBusyId] = useState<string | null>(null);

  if (isLoading || !data || data.totalItems === 0) return null;

  const handleRestock = async (item: RefillShoppingItem) => {
    setBusyId(item.medicationId);
    try {
      await restockMutation.mutateAsync({ id: item.medicationId, amount: item.suggestedRestockQty });
      Alert.alert(
        '✅ Refill Restocked',
        `Added +${item.suggestedRestockQty} pills to ${item.patientName}'s ${item.medicationName} and logged a handoff note for your care circle.`,
      );
    } catch {
      Alert.alert('Error', 'Could not update medication pill count.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <View style={styles.card}>
      <View style={styles.headerRow}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>🛒 Refill Shopping List ({data.totalItems})</Text>
          <Text style={styles.sub}>Low-supply medicines across all linked loved ones</Text>
        </View>
        {data.criticalCount > 0 && (
          <View style={styles.critBadge}>
            <Text style={styles.critBadgeText}>{data.criticalCount} urgent</Text>
          </View>
        )}
      </View>

      {data.items.slice(0, 6).map((item) => {
        const isCritical = item.urgency === 'CRITICAL';
        const isBusy = busyId === item.medicationId;
        return (
          <View key={item.medicationId} style={styles.row}>
            <View style={{ flex: 1 }}>
              <Text style={styles.medTitle}>
                {item.medicationName} ({item.dosage})
              </Text>
              <Text style={styles.medSub}>
                {item.patientName} •{' '}
                <Text style={{ color: isCritical ? Colors.criticalText : Colors.mediumText, fontWeight: '800' }}>
                  {item.daysUntilRunOut}d left ({item.pillsRemaining} pills)
                </Text>
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.restockBtn, isBusy && { opacity: 0.6 }]}
              disabled={isBusy}
              onPress={() => { void handleRestock(item); }}
            >
              {isBusy ? (
                <ActivityIndicator color={Colors.white} size="small" />
              ) : (
                <Text style={styles.restockText}>✓ +{item.suggestedRestockQty}</Text>
              )}
            </TouchableOpacity>
          </View>
        );
      })}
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
      borderLeftColor: Colors.mediumText,
      padding: Spacing.md,
      marginBottom: Spacing.md,
      gap: 6,
      ...Shadow.sm,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
    title: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    critBadge: { backgroundColor: Colors.criticalBg, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
    critBadgeText: { fontSize: 10, fontWeight: '800', color: Colors.criticalText },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
      borderTopWidth: 1,
      borderTopColor: Colors.border,
      paddingTop: 8,
    },
    medTitle: { fontSize: 12, fontWeight: '800', color: Colors.textMain },
    medSub: { fontSize: 11, color: Colors.textMuted, marginTop: 1 },
    restockBtn: {
      backgroundColor: Colors.teal,
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: Radius.full,
    },
    restockText: { color: Colors.white, fontSize: 11, fontWeight: '800' },
  });
