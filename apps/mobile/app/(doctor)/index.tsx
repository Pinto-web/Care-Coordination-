import React from 'react';
import { View, Text, StyleSheet, FlatList, ActivityIndicator, RefreshControl, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { useAuthStore } from '../../src/store/auth.store';
import { useMyPatients } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';

type Patient = {
  id: string; name: string; email: string; patientUsername?: string;
  adherenceRate?: number; prescriptionsCount?: number;
  medications?: Array<{ id: string; name: string; criticality: string }>;
};

export default function DoctorPatientsScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const router = useRouter();
  const { user } = useAuthStore();
  const { data: patients, isLoading, refetch, isRefetching } = useMyPatients(user?.email);

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>⚕️ My Patients</Text>
        <Text style={styles.sub}>Dr. {user?.name}  •  {user?.specialization ?? 'General Medicine'}</Text>
      </View>
      {isLoading ? (
        <ActivityIndicator color={Colors.blue} size="large" style={{ marginTop: Spacing.xl }} />
      ) : (
        <FlatList
          data={(patients ?? []) as Patient[]}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.blue} colors={[Colors.blue]} progressBackgroundColor={Colors.card} />}
          ListEmptyComponent={() => (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyEmoji}>👥</Text>
              <Text style={styles.emptyTitle}>No patients assigned yet</Text>
              <Text style={styles.emptySub}>Patients select their doctor during onboarding</Text>
            </View>
          )}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={styles.patientCard}
              activeOpacity={0.85}
              onPress={() => {
                if (item.patientUsername) {
                  router.push(`/(doctor)/patient/${encodeURIComponent(item.patientUsername)}` as never);
                }
              }}
              accessibilityRole="button"
              accessibilityLabel={`Open clinical dossier for ${item.name}`}
            >
              <View style={styles.cardHeader}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>{item.name?.charAt(0) ?? '?'}</Text>
                </View>
                <View style={{ flex: 1, marginLeft: Spacing.md }}>
                  <Text style={styles.patientName}>{item.name}</Text>
                  <Text style={styles.patientUsername}>@{item.patientUsername ?? item.email}</Text>
                </View>
                <View style={[styles.rateBadge, { backgroundColor: (item.adherenceRate ?? 100) >= 80 ? Colors.takenBg : Colors.pendingBg }]}>
                  <Text style={[styles.rateText, { color: (item.adherenceRate ?? 100) >= 80 ? Colors.takenText : Colors.pendingText }]}>
                    {item.adherenceRate ?? 100}%
                  </Text>
                </View>
              </View>
              {/* Medications */}
              <View style={styles.medsRow}>
                <Text style={styles.medsLabel}>{item.prescriptionsCount ?? 0} medications</Text>
                {(item.medications ?? []).slice(0, 3).map((m) => (
                  <View key={m.id} style={styles.medChip}>
                    <Text style={styles.medChipText}>{m.name}</Text>
                  </View>
                ))}
              </View>
              <Text style={styles.dossierLink}>Open Clinical Dossier ›</Text>
            </TouchableOpacity>
          )}
        />
      )}
    </SafeAreaView>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  list: { padding: Spacing.lg, paddingBottom: 40 },
  patientCard: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.lg, marginBottom: Spacing.md, ...Shadow.sm },
  cardHeader: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.sm },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: Colors.blue, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 22, fontWeight: '800', color: Colors.white },
  patientName: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  patientUsername: { fontSize: FontSize.xs, color: Colors.textMuted },
  rateBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: Radius.full },
  rateText: { fontSize: FontSize.sm, fontWeight: '800' },
  medsRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.xs },
  medsLabel: { fontSize: FontSize.xs, color: Colors.textMuted, marginRight: Spacing.xs },
  medChip: { backgroundColor: Colors.blueLight, paddingHorizontal: 8, paddingVertical: 3, borderRadius: Radius.full },
  medChipText: { fontSize: FontSize.xs, color: Colors.blueDark, fontWeight: '600' },
  dossierLink: { fontSize: FontSize.xs, color: Colors.blueDark, fontWeight: '700', marginTop: Spacing.sm, textAlign: 'right' },
  emptyCard: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain },
  emptySub: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.sm },
});
