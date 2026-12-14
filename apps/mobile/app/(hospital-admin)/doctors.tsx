import React from 'react';
import { View, Text, StyleSheet, ScrollView, FlatList, ActivityIndicator, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useDoctors } from '../../src/api/hooks';
import { Colors, Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../../src/theme';

export default function DoctorsScreen() {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data: doctors, isLoading, refetch, isRefetching } = useDoctors();

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.headerBar}>
        <Text style={styles.title}>⚕️ All Doctors</Text>
        <Text style={styles.sub}>{(doctors ?? []).length} registered doctors</Text>
      </View>
      {isLoading ? (
        <ActivityIndicator color={Colors.teal} size="large" style={{ marginTop: Spacing.xl }} />
      ) : (
        <FlatList
          data={(doctors ?? []) as Array<{ id: string; name: string; email: string; specialization?: string; hospital?: string; phone?: string; patientCount?: number; doctorCode?: string }>}
          keyExtractor={item => item.id}
          contentContainerStyle={styles.list}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => { void refetch(); }} tintColor={Colors.teal} colors={[Colors.teal]} progressBackgroundColor={Colors.card} />}
          ListEmptyComponent={() => (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyEmoji}>⚕️</Text>
              <Text style={styles.emptyTitle}>No doctors yet</Text>
              <Text style={styles.emptySub}>Go to Codes tab to generate signup codes</Text>
            </View>
          )}
          renderItem={({ item }) => (
            <View style={styles.card}>
              <View style={styles.cardTop}>
                <View style={styles.avatar}><Text style={styles.avatarText}>{item.name?.charAt(0) ?? 'D'}</Text></View>
                <View style={{ flex: 1, marginLeft: Spacing.md }}>
                  <Text style={styles.name}>Dr. {item.name}</Text>
                  <Text style={styles.email}>{item.email}</Text>
                </View>
                <View style={styles.ptsBox}><Text style={styles.ptsText}>{item.patientCount ?? 0}</Text><Text style={styles.ptsLabel}>patients</Text></View>
              </View>
              <View style={styles.infoRow}>
                <InfoChip emoji="🎓" text={item.specialization ?? 'General Medicine'} />
                <InfoChip emoji="🏥" text={item.hospital ?? 'Not set'} />
                {item.phone && <InfoChip emoji="📞" text={item.phone} />}
              </View>
              {item.doctorCode && (
                <View style={styles.codeRow}><Text style={styles.codeLabel}>Code: </Text><Text style={styles.codeValue}>{item.doctorCode}</Text></View>
              )}
            </View>
          )}
        />
      )}
    </SafeAreaView>
  );
}

function InfoChip({ emoji, text }: { emoji: string; text: string }) {
  const styles = useThemedStyles(createStyles);
  return (
    <View style={styles.chip}>
      <Text style={styles.chipEmoji}>{emoji}</Text>
      <Text style={styles.chipText} numberOfLines={1}>{text}</Text>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  headerBar: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.lg, paddingBottom: Spacing.sm },
  title: { fontSize: FontSize.xxl, fontWeight: '800', color: Colors.textMain },
  sub: { fontSize: FontSize.sm, color: Colors.textMuted },
  list: { padding: Spacing.lg, paddingBottom: 40 },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, padding: Spacing.lg, marginBottom: Spacing.md, ...Shadow.md },
  cardTop: { flexDirection: 'row', alignItems: 'center', marginBottom: Spacing.sm },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: Colors.teal, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontSize: 22, fontWeight: '800', color: Colors.white },
  name: { fontSize: FontSize.md, fontWeight: '800', color: Colors.textMain },
  email: { fontSize: FontSize.xs, color: Colors.textMuted },
  ptsBox: { alignItems: 'center' },
  ptsText: { fontSize: FontSize.xl, fontWeight: '900', color: Colors.teal },
  ptsLabel: { fontSize: 10, color: Colors.textMuted },
  infoRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  chip: { flexDirection: 'row', alignItems: 'center', backgroundColor: Colors.tealLight, borderRadius: Radius.full, paddingHorizontal: Spacing.sm, paddingVertical: 4, maxWidth: '60%' },
  chipEmoji: { fontSize: 12, marginRight: 4 },
  chipText: { fontSize: FontSize.xs, color: Colors.tealDark, fontWeight: '600' },
  codeRow: { flexDirection: 'row', marginTop: Spacing.sm, alignItems: 'center' },
  codeLabel: { fontSize: FontSize.xs, color: Colors.textMuted },
  codeValue: { fontSize: FontSize.sm, fontWeight: '900', color: Colors.teal, letterSpacing: 3 },
  emptyCard: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.xxl },
  emptyEmoji: { fontSize: 48, marginBottom: Spacing.md },
  emptyTitle: { fontSize: FontSize.lg, fontWeight: '700', color: Colors.textMain },
  emptySub: { fontSize: FontSize.sm, color: Colors.textMuted, textAlign: 'center', marginTop: Spacing.sm },
});
