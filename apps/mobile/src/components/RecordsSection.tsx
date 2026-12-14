import React, { useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, Modal, Alert, Linking } from 'react-native';
import * as Notifications from 'expo-notifications';
import {
  useAppointments, useCreateAppointment, useUpdateAppointment, useDeleteAppointment,
  useDocuments, useCreateDocument, useDeleteDocument,
} from '../api/hooks';
import { Spacing, Radius, FontSize, Shadow, useTheme, useThemedStyles, type ThemeColors } from '../theme';

const DOC_CATEGORIES = ['Prescription', 'Lab Report', 'Discharge Summary', 'Imaging', 'Other'] as const;

export function RecordsSection({ patientUsername, canEdit = true }: { patientUsername: string; canEdit?: boolean }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);

  const { data: appts = [] } = useAppointments(patientUsername);
  const { data: docs = [] } = useDocuments(patientUsername);
  const createAppt = useCreateAppointment();
  const updateAppt = useUpdateAppointment();
  const deleteAppt = useDeleteAppointment();
  const createDoc = useCreateDocument();
  const deleteDoc = useDeleteDocument();

  const [apptOpen, setApptOpen] = useState(false);
  const [apptTitle, setApptTitle] = useState('');
  const [apptDoctor, setApptDoctor] = useState('');
  const [apptLocation, setApptLocation] = useState('');
  const [apptDate, setApptDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 86_400_000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 10:00`;
  });
  const [apptNotes, setApptNotes] = useState('');

  const [docOpen, setDocOpen] = useState(false);
  const [docTitle, setDocTitle] = useState('');
  const [docCat, setDocCat] = useState<(typeof DOC_CATEGORIES)[number]>('Lab Report');
  const [docUrl, setDocUrl] = useState('');
  const [docNotes, setDocNotes] = useState('');

  const saveAppointment = async () => {
    if (apptTitle.trim().length < 2) {
      Alert.alert('Required', 'Enter an appointment title (e.g. Cardiology Follow-up).');
      return;
    }
    const isoCandidate = apptDate.trim().replace(' ', 'T');
    const parsed = new Date(isoCandidate);
    if (Number.isNaN(parsed.getTime())) {
      Alert.alert('Invalid Date', 'Use format YYYY-MM-DD HH:MM (e.g. 2026-12-15 10:30).');
      return;
    }
    try {
      await createAppt.mutateAsync({
        patientUsername,
        title: apptTitle.trim(),
        doctorName: apptDoctor.trim() || undefined,
        location: apptLocation.trim() || undefined,
        scheduledAt: parsed.toISOString(),
        notes: apptNotes.trim() || undefined,
      });
      // Schedule a best-effort local 2-hour advance reminder on this device
      const twoHoursBefore = parsed.getTime() - 2 * 3600 * 1000;
      if (twoHoursBefore > Date.now()) {
        void Notifications.scheduleNotificationAsync({
          content: {
            title: '📅 Upcoming Appointment in 2 hours',
            body: `${apptTitle.trim()}${apptLocation.trim() ? ` at ${apptLocation.trim()}` : ''}`,
            sound: 'default',
          },
          trigger: {
            type: Notifications.SchedulableTriggerInputTypes.DATE,
            date: new Date(twoHoursBefore),
          },
        }).catch(() => undefined);
      }
      setApptTitle('');
      setApptDoctor('');
      setApptLocation('');
      setApptNotes('');
      setApptOpen(false);
      Alert.alert('✅ Scheduled', 'Appointment added to the care timeline.');
    } catch {
      Alert.alert('Error', 'Could not schedule appointment.');
    }
  };

  const saveDocument = async () => {
    if (docTitle.trim().length < 2) {
      Alert.alert('Required', 'Enter a document title (e.g. HbA1c Blood Test).');
      return;
    }
    try {
      await createDoc.mutateAsync({
        patientUsername,
        title: docTitle.trim(),
        category: docCat,
        fileUrl: docUrl.trim() || undefined,
        notes: docNotes.trim() || undefined,
      });
      setDocTitle('');
      setDocUrl('');
      setDocNotes('');
      setDocOpen(false);
      Alert.alert('✅ Saved', 'Record added to the patient document vault.');
    } catch {
      Alert.alert('Error', 'Could not save document. Check URL format if provided.');
    }
  };

  return (
    <View>
      {/* Appointments */}
      <View style={styles.sectionRow}>
        <Text style={styles.sectionTitle}>📅 Follow-up Appointments</Text>
        {canEdit && (
          <TouchableOpacity style={styles.addBtn} onPress={() => setApptOpen(true)}>
            <Text style={styles.addBtnText}>+ Schedule</Text>
          </TouchableOpacity>
        )}
      </View>
      {appts.length === 0 ? (
        <View style={styles.card}><Text style={styles.meta}>No upcoming appointments scheduled.</Text></View>
      ) : (
        appts.slice(0, 6).map((a) => (
          <View key={a.id} style={styles.card}>
            <View style={styles.rowTop}>
              <Text style={styles.rowTitle}>{a.title}</Text>
              <Text style={[styles.statusTag, a.status === 'completed' && { color: Colors.takenText }]}>{a.status.toUpperCase()}</Text>
            </View>
            <Text style={styles.meta}>
              {new Date(a.scheduledAt).toLocaleString()}
              {a.doctorName ? ` • ${a.doctorName}` : ''}
              {a.location ? ` • ${a.location}` : ''}
            </Text>
            {a.notes ? <Text style={styles.noteLine}>{a.notes}</Text> : null}
            {canEdit && a.status === 'scheduled' && (
              <View style={styles.actionRow}>
                <TouchableOpacity
                  style={[styles.smallPill, updateAppt.isPending && { opacity: 0.6 }]}
                  disabled={updateAppt.isPending}
                  onPress={() =>
                    updateAppt.mutate(
                      { id: a.id, status: 'completed' },
                      { onError: () => Alert.alert('Error', 'Could not update appointment.') },
                    )
                  }
                >
                  <Text style={styles.smallPillText}>✓ Mark Done</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallDangerPill, deleteAppt.isPending && { opacity: 0.6 }]}
                  disabled={deleteAppt.isPending}
                  onPress={() =>
                    Alert.alert('Remove Appointment', `Remove "${a.title}"?`, [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Remove',
                        style: 'destructive',
                        onPress: () =>
                          deleteAppt.mutate(a.id, {
                            onError: () => Alert.alert('Error', 'Could not remove appointment.'),
                          }),
                      },
                    ])
                  }
                >
                  <Text style={styles.smallDangerText}>Remove</Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        ))
      )}

      {/* Document Vault */}
      <View style={styles.sectionRow}>
        <Text style={styles.sectionTitle}>🗂️ Prescriptions & Lab Vault</Text>
        {canEdit && (
          <TouchableOpacity style={styles.addBtn} onPress={() => setDocOpen(true)}>
            <Text style={styles.addBtnText}>+ Add Record</Text>
          </TouchableOpacity>
        )}
      </View>
      {docs.length === 0 ? (
        <View style={styles.card}><Text style={styles.meta}>No lab reports or prescriptions saved yet.</Text></View>
      ) : (
        docs.slice(0, 8).map((d) => (
          <View key={d.id} style={styles.card}>
            <View style={styles.rowTop}>
              <Text style={styles.rowTitle}>{d.title}</Text>
              <Text style={styles.catTag}>{d.category}</Text>
            </View>
            <Text style={styles.meta}>
              Added {new Date(d.createdAt).toLocaleDateString()}{d.uploadedByName ? ` by ${d.uploadedByName}` : ''}
            </Text>
            {d.notes ? <Text style={styles.noteLine}>{d.notes}</Text> : null}
            <View style={styles.actionRow}>
              {d.fileUrl ? (
                <TouchableOpacity
                  style={styles.smallPill}
                  onPress={() => {
                    if (!/^https?:\/\//i.test(d.fileUrl!)) {
                      Alert.alert('Unsupported Link', 'Only http:// and https:// links can be opened.');
                      return;
                    }
                    void Linking.openURL(d.fileUrl!).catch(() =>
                      Alert.alert('Cannot Open Link', 'Unable to open this attachment link on this device.'),
                    );
                  }}
                >
                  <Text style={styles.smallPillText}>🔗 Open Attachment</Text>
                </TouchableOpacity>
              ) : null}
              {canEdit && (
                <TouchableOpacity
                  style={[styles.smallDangerPill, deleteDoc.isPending && { opacity: 0.6 }]}
                  disabled={deleteDoc.isPending}
                  onPress={() =>
                    Alert.alert('Delete Record', `Permanently delete "${d.title}"?`, [
                      { text: 'Cancel', style: 'cancel' },
                      {
                        text: 'Delete',
                        style: 'destructive',
                        onPress: () =>
                          deleteDoc.mutate(d.id, {
                            onError: () => Alert.alert('Error', 'Could not delete document.'),
                          }),
                      },
                    ])
                  }
                >
                  <Text style={styles.smallDangerText}>Delete</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        ))
      )}

      {/* Schedule Appointment Modal */}
      <Modal visible={apptOpen} transparent animationType="slide" onRequestClose={() => setApptOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={styles.modalTitle}>📅 Schedule Appointment</Text>
            <TextInput style={styles.input} placeholder="Visit title (e.g. Cardiology Review)" placeholderTextColor={Colors.textLight} value={apptTitle} onChangeText={setApptTitle} />
            <TextInput style={styles.input} placeholder="Date & time (YYYY-MM-DD HH:MM)" placeholderTextColor={Colors.textLight} value={apptDate} onChangeText={setApptDate} />
            <TextInput style={styles.input} placeholder="Doctor name (optional)" placeholderTextColor={Colors.textLight} value={apptDoctor} onChangeText={setApptDoctor} />
            <TextInput style={styles.input} placeholder="Clinic / Hospital location (optional)" placeholderTextColor={Colors.textLight} value={apptLocation} onChangeText={setApptLocation} />
            <TextInput style={styles.input} placeholder="Notes / fasting instructions (optional)" placeholderTextColor={Colors.textLight} value={apptNotes} onChangeText={setApptNotes} />
            <View style={styles.modalBtns}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setApptOpen(false)}><Text style={styles.cancelText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveBtn, createAppt.isPending && { opacity: 0.6 }]}
                disabled={createAppt.isPending}
                onPress={() => { void saveAppointment(); }}
              >
                <Text style={styles.saveText}>{createAppt.isPending ? 'Saving…' : 'Save'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Add Document Modal */}
      <Modal visible={docOpen} transparent animationType="slide" onRequestClose={() => setDocOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={styles.modalTitle}>🗂️ Add Prescription / Lab Report</Text>
            <View style={styles.catRow}>
              {DOC_CATEGORIES.map((c) => (
                <TouchableOpacity key={c} style={[styles.catChip, docCat === c && styles.catChipActive]} onPress={() => setDocCat(c)}>
                  <Text style={[styles.catChipText, docCat === c && styles.catChipTextActive]}>{c}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <TextInput style={styles.input} placeholder="Document title (e.g. Lipid Panel Dec 2026)" placeholderTextColor={Colors.textLight} value={docTitle} onChangeText={setDocTitle} />
            <TextInput style={styles.input} placeholder="Secure report link / URL (optional)" placeholderTextColor={Colors.textLight} value={docUrl} onChangeText={setDocUrl} autoCapitalize="none" />
            <TextInput style={styles.input} placeholder="Summary / key lab values (optional)" placeholderTextColor={Colors.textLight} value={docNotes} onChangeText={setDocNotes} multiline />
            <View style={styles.modalBtns}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setDocOpen(false)}><Text style={styles.cancelText}>Cancel</Text></TouchableOpacity>
              <TouchableOpacity
                style={[styles.saveBtn, createDoc.isPending && { opacity: 0.6 }]}
                disabled={createDoc.isPending}
                onPress={() => { void saveDocument(); }}
              >
                <Text style={styles.saveText}>{createDoc.isPending ? 'Saving…' : 'Save Record'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const createStyles = (Colors: ThemeColors) => StyleSheet.create({
  sectionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: Spacing.md, marginBottom: Spacing.sm },
  sectionTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain },
  addBtn: { backgroundColor: Colors.teal, borderRadius: Radius.full, paddingHorizontal: 12, paddingVertical: 6 },
  addBtnText: { color: Colors.white, fontWeight: '800', fontSize: FontSize.xs },
  card: { backgroundColor: Colors.card, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md, marginBottom: Spacing.sm, ...Shadow.sm },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: Spacing.sm },
  rowTitle: { flex: 1, fontSize: FontSize.sm, fontWeight: '700', color: Colors.textMain },
  statusTag: { fontSize: 10, fontWeight: '800', color: Colors.indigoDark },
  catTag: { fontSize: 10, fontWeight: '800', color: Colors.tealDark },
  meta: { fontSize: FontSize.xs, color: Colors.textMuted, marginTop: 2 },
  noteLine: { fontSize: FontSize.xs, color: Colors.textMuted, fontStyle: 'italic', marginTop: 4 },
  actionRow: { flexDirection: 'row', gap: Spacing.xs, marginTop: Spacing.sm },
  smallPill: { backgroundColor: Colors.tealLight, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5 },
  smallPillText: { color: Colors.tealDark, fontSize: 11, fontWeight: '800' },
  smallDangerPill: { backgroundColor: Colors.missedBg, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5 },
  smallDangerText: { color: Colors.missedText, fontSize: 11, fontWeight: '800' },
  backdrop: { flex: 1, backgroundColor: 'rgba(15,23,42,0.55)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: Colors.card, borderTopLeftRadius: Radius.lg, borderTopRightRadius: Radius.lg, padding: Spacing.lg, paddingBottom: Spacing.xxl },
  modalTitle: { fontSize: FontSize.lg, fontWeight: '800', color: Colors.textMain, marginBottom: Spacing.md },
  catRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs, marginBottom: Spacing.sm },
  catChip: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.full, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: Colors.subtle },
  catChipActive: { backgroundColor: Colors.teal, borderColor: Colors.teal },
  catChipText: { fontSize: FontSize.xs, color: Colors.textMuted, fontWeight: '700' },
  catChipTextActive: { color: Colors.white },
  input: { borderWidth: 1.5, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: 11, fontSize: FontSize.sm, color: Colors.textMain, backgroundColor: Colors.subtle, marginBottom: Spacing.sm },
  modalBtns: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs },
  cancelBtn: { flex: 1, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', backgroundColor: Colors.subtle },
  cancelText: { fontWeight: '700', color: Colors.textMuted },
  saveBtn: { flex: 1, borderRadius: Radius.full, paddingVertical: 12, alignItems: 'center', backgroundColor: Colors.teal },
  saveText: { fontWeight: '800', color: Colors.white },
});
