import React, { useState } from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity, ActivityIndicator, Alert } from 'react-native';
import { useCareHandoffs, usePostCareHandoff } from '../api/hooks';
import { FontSize, Radius, Shadow, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

export function CareHandoffCard({ patientUsername }: { patientUsername: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const { data: handoffs = [], isLoading } = useCareHandoffs(patientUsername);
  const postMutation = usePostCareHandoff();
  const [message, setMessage] = useState('');

  const handlePost = async () => {
    const trimmed = message.trim();
    if (trimmed.length < 2) return;
    try {
      await postMutation.mutateAsync({ patientUsername, message: trimmed });
      setMessage('');
    } catch {
      Alert.alert('Error', 'Could not post care handoff note.');
    }
  };

  return (
    <View style={styles.card}>
      <Text style={styles.title}>🤝 Care Circle Shift Handoff</Text>
      <Text style={styles.sub}>Share quick updates with family caregivers & care team</Text>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.input}
          placeholder="e.g. Picked up Metformin refill / Called Mom at 10 AM..."
          placeholderTextColor={Colors.textLight}
          value={message}
          onChangeText={setMessage}
        />
        <TouchableOpacity
          style={[styles.postBtn, (postMutation.isPending || message.trim().length < 2) && { opacity: 0.55 }]}
          disabled={postMutation.isPending || message.trim().length < 2}
          onPress={() => { void handlePost(); }}
        >
          {postMutation.isPending ? (
            <ActivityIndicator size="small" color={Colors.white} />
          ) : (
            <Text style={styles.postBtnText}>Post</Text>
          )}
        </TouchableOpacity>
      </View>

      {isLoading ? (
        <ActivityIndicator color={Colors.indigo} size="small" style={{ marginTop: 6 }} />
      ) : handoffs.length === 0 ? (
        <Text style={styles.empty}>No handoff notes yet. Coordinate refills, calls, or visits here.</Text>
      ) : (
        handoffs.slice(0, 6).map((h) => (
          <View key={h.id} style={styles.noteRow}>
            <View style={styles.noteHeader}>
              <Text style={styles.author}>{h.authorName}</Text>
              <Text style={styles.meta}>
                {h.authorRole} • {new Date(h.createdAt).toLocaleString()}
              </Text>
            </View>
            <Text style={styles.msg}>{h.message}</Text>
          </View>
        ))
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
      padding: Spacing.md,
      marginBottom: Spacing.md,
      gap: Spacing.xs,
      ...Shadow.sm,
    },
    title: { fontSize: FontSize.sm, fontWeight: '800', color: Colors.textMain },
    sub: { fontSize: 11, color: Colors.textMuted, marginBottom: 4 },
    inputRow: { flexDirection: 'row', gap: Spacing.xs, alignItems: 'center' },
    input: {
      flex: 1,
      borderWidth: 1,
      borderColor: Colors.border,
      borderRadius: Radius.md,
      paddingHorizontal: 10,
      paddingVertical: 8,
      fontSize: FontSize.xs,
      color: Colors.textMain,
      backgroundColor: Colors.subtle,
    },
    postBtn: {
      backgroundColor: Colors.indigo,
      borderRadius: Radius.md,
      paddingHorizontal: 14,
      paddingVertical: 9,
    },
    postBtnText: { color: Colors.white, fontSize: FontSize.xs, fontWeight: '800' },
    empty: { fontSize: 11, color: Colors.textMuted, marginTop: 4 },
    noteRow: {
      borderTopWidth: 1,
      borderTopColor: Colors.border,
      paddingTop: 8,
      marginTop: 4,
    },
    noteHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
    author: { fontSize: 12, fontWeight: '800', color: Colors.textMain },
    meta: { fontSize: 10, color: Colors.textMuted },
    msg: { fontSize: 12, color: Colors.textMain, marginTop: 2, lineHeight: 17 },
  });
