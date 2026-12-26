import React from 'react';
import { TouchableOpacity, Text, StyleSheet, Alert, Platform, Share, ActivityIndicator } from 'react-native';
import { useFetchVisitSummary, type VisitSummaryResponse } from '../api/hooks';
import { FontSize, Radius, Spacing, useTheme, useThemedStyles, type ThemeColors } from '../theme';

function escapeHtml(input: string | number | null | undefined): string {
  return String(input ?? '—')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildPlainTextSummary(s: VisitSummaryResponse): string {
  const p = s.patient;
  const lines: string[] = [
    `MEDCARE CLINICAL VISIT SUMMARY`,
    `Generated: ${new Date(s.generatedAt).toLocaleString()}`,
    `Patient: ${p.name} (@${p.patientUsername ?? '—'})`,
    `Profile: Age ${p.age ?? '—'} | Weight ${p.weightKg ?? '—'} kg | eGFR ${p.egfr ?? '—'} mL/min`,
    `Assigned Doctor: ${p.assignedDoctorName ? `Dr. ${p.assignedDoctorName}` : 'Unassigned'} (${p.hospital ?? 'General Hospital'})`,
    ``,
    `30-DAY ADHERENCE (${s.adherence30d.startDate} to ${s.adherence30d.endDate}): ${s.adherence30d.adherencePct ?? '—'}% (Taken ${s.adherence30d.taken}, Missed ${s.adherence30d.missed}, Skipped ${s.adherence30d.skipped})`,
    `LATEST RISK: ${s.latestRisk ? `${s.latestRisk.riskLevel} (Score ${s.latestRisk.riskScore ?? '—'})` : 'LOW'}`,
    ``,
    `ALLERGIES (${s.allergies.length}):`,
    ...(s.allergies.length > 0
      ? s.allergies.map((a) => `  • ${a.allergen} [${a.severity ?? 'Moderate'}]${a.reaction ? ` — ${a.reaction}` : ''}`)
      : ['  • None recorded']),
    ``,
    `CONDITIONS (${s.conditions.length}):`,
    ...(s.conditions.length > 0
      ? s.conditions.map((c) => `  • ${c.diseaseName} (${c.severity ?? 'Moderate'})`)
      : ['  • None recorded']),
    ``,
    `ACTIVE MEDICATIONS (${s.activeMedications.length}):`,
    ...(s.activeMedications.length > 0
      ? s.activeMedications.map((m) => {
          const slots = m.timeSlots.map((t) => `${t.slot} ${t.time}`).join(', ');
          const ov = m.overrideReason ? ` [Doctor Override: ${m.overrideReason}]` : '';
          return `  • ${m.name} ${m.dosage} — ${slots || 'As directed'} (${m.mealRelation ?? 'Anytime'})${ov}`;
        })
      : ['  • None active']),
    ``,
    `RECENT VITALS (last ${s.recentVitals.length}):`,
    ...(s.recentVitals.length > 0
      ? s.recentVitals.slice(0, 5).map(
          (v) =>
            `  • ${v.date}: Mood ${v.mood ?? '—'}, Pain ${v.painLevel ?? '—'}/10` +
            `${v.bpSystolic ? `, BP ${v.bpSystolic}/${v.bpDiastolic ?? '—'}` : ''}` +
            `${v.bloodGlucose ? `, Glucose ${v.bloodGlucose}` : ''}` +
            `${v.spo2 ? `, SpO2 ${v.spo2}%` : ''}`,
        )
      : ['  • None recorded']),
  ];
  return lines.join('\n');
}

function buildPrintableHtml(s: VisitSummaryResponse): string {
  const p = s.patient;
  const medsHtml = s.activeMedications.length
    ? s.activeMedications
        .map(
          (m) => `<tr>
            <td><strong>${escapeHtml(m.name)}</strong><br/><small>${escapeHtml(m.category)}</small></td>
            <td>${escapeHtml(m.dosage)}</td>
            <td>${escapeHtml(m.timeSlots.map((t) => `${t.slot} (${t.time})`).join(', ') || 'As directed')}</td>
            <td>${escapeHtml(m.prescribedByDoctor)}${m.overrideReason ? `<br/><small style="color:#9a3412">Override: ${escapeHtml(m.overrideReason)}</small>` : ''}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="4">No active medications</td></tr>`;

  const vitalsHtml = s.recentVitals.length
    ? s.recentVitals
        .slice(0, 7)
        .map(
          (v) => `<tr>
            <td>${escapeHtml(v.date)}</td>
            <td>${escapeHtml(v.mood)}</td>
            <td>${escapeHtml(v.painLevel != null ? `${v.painLevel}/10` : '—')}</td>
            <td>${escapeHtml(v.bpSystolic ? `${v.bpSystolic}/${v.bpDiastolic ?? '—'}` : '—')}</td>
            <td>${escapeHtml(v.bloodGlucose ?? '—')}</td>
            <td>${escapeHtml(v.spo2 != null ? `${v.spo2}%` : '—')}</td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="6">No recent check-ins</td></tr>`;

  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>MedCare Visit Summary — ${escapeHtml(p.name)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; max-width: 820px; margin: 24px auto; padding: 0 20px; line-height: 1.45; }
    h1 { color: #1f5e5b; margin: 0 0 4px; font-size: 22px; }
    h2 { color: #1f5e5b; border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; margin: 18px 0 8px; font-size: 14px; text-transform: uppercase; letter-spacing: 0.04em; }
    .meta { color: #475569; font-size: 12px; margin-bottom: 14px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 12px; }
    .box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px; font-size: 12px; }
    .box strong { display: block; font-size: 15px; color: #0f172a; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 6px; }
    th, td { border: 1px solid #e2e8f0; padding: 6px 8px; text-align: left; vertical-align: top; }
    th { background: #f1f5f9; font-weight: 700; }
    .pill { display: inline-block; background: #fee2e2; color: #991b1b; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 700; margin: 2px 4px 2px 0; }
    .cond { background: #e0f2fe; color: #075985; }
    @media print { body { margin: 0; } }
  </style>
</head>
<body>
  <h1>MedCare Clinical Visit Summary</h1>
  <div class="meta">
    Generated ${escapeHtml(new Date(s.generatedAt).toLocaleString())} •
    <strong>${escapeHtml(p.name)}</strong> (@${escapeHtml(p.patientUsername)}) •
    Doctor: ${escapeHtml(p.assignedDoctorName ? `Dr. ${p.assignedDoctorName}` : 'Unassigned')} •
    ${escapeHtml(p.hospital ?? 'General Hospital')}
  </div>
  <div class="grid">
    <div class="box">Clinical Profile<strong>Age ${escapeHtml(p.age)} • ${escapeHtml(p.weightKg)} kg • eGFR ${escapeHtml(p.egfr)}</strong></div>
    <div class="box">30-Day Adherence<strong>${escapeHtml(s.adherence30d.adherencePct != null ? `${s.adherence30d.adherencePct}%` : '—')} (${s.adherence30d.taken} taken / ${s.adherence30d.missed} missed)</strong></div>
    <div class="box">Current Risk Status<strong>${escapeHtml(s.latestRisk?.riskLevel ?? 'LOW')} (Score ${escapeHtml(s.latestRisk?.riskScore ?? 15)})</strong></div>
  </div>
  <h2>Allergies & Conditions</h2>
  <div>
    ${s.allergies.length ? s.allergies.map((a) => `<span class="pill">Allergy: ${escapeHtml(a.allergen)} (${escapeHtml(a.severity)})</span>`).join('') : '<small>No drug allergies recorded.</small>'}
  </div>
  <div style="margin-top:6px">
    ${s.conditions.length ? s.conditions.map((c) => `<span class="pill cond">${escapeHtml(c.diseaseName)} (${escapeHtml(c.severity)})</span>`).join('') : '<small>No chronic conditions recorded.</small>'}
  </div>
  <h2>Active Medications (${s.activeMedications.length})</h2>
  <table>
    <thead><tr><th>Medication</th><th>Dosage</th><th>Schedule</th><th>Prescriber / Override</th></tr></thead>
    <tbody>${medsHtml}</tbody>
  </table>
  <h2>Recent Vitals & Check-ins</h2>
  <table>
    <thead><tr><th>Date</th><th>Mood</th><th>Pain</th><th>Blood Pressure</th><th>Glucose</th><th>SpO2</th></tr></thead>
    <tbody>${vitalsHtml}</tbody>
  </table>
</body>
</html>`;
}

export function VisitSummaryButton({ patientUsername, label = '🩺 Print / Export Visit Summary Sheet' }: { patientUsername: string; label?: string }) {
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(createStyles);
  const fetchSummary = useFetchVisitSummary();

  const onExport = async () => {
    try {
      const summary = await fetchSummary.mutateAsync(patientUsername);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        const win = window.open('', '_blank', 'width=900,height=720');
        if (win) {
          win.document.open();
          win.document.write(buildPrintableHtml(summary));
          win.document.close();
          win.focus();
          setTimeout(() => { win.print(); }, 250);
          return;
        }
      }
      await Share.share({
        title: `MedCare Visit Summary — ${summary.patient.name}`,
        message: buildPlainTextSummary(summary),
      });
    } catch {
      Alert.alert('Export Error', 'Could not generate the clinical visit summary.');
    }
  };

  return (
    <TouchableOpacity
      style={[styles.btn, fetchSummary.isPending && { opacity: 0.65 }]}
      disabled={fetchSummary.isPending}
      onPress={() => { void onExport(); }}
      accessibilityRole="button"
      accessibilityLabel="Export clinical visit summary sheet"
    >
      {fetchSummary.isPending ? (
        <ActivityIndicator size="small" color={Colors.tealDark} />
      ) : (
        <Text style={styles.btnText}>{label}</Text>
      )}
    </TouchableOpacity>
  );
}

const createStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    btn: {
      backgroundColor: Colors.tealLight,
      borderWidth: 1,
      borderColor: Colors.teal,
      borderRadius: Radius.md,
      paddingVertical: 11,
      paddingHorizontal: Spacing.md,
      alignItems: 'center',
      marginBottom: Spacing.md,
    },
    btnText: {
      color: Colors.tealDark,
      fontSize: FontSize.xs,
      fontWeight: '800',
    },
  });
