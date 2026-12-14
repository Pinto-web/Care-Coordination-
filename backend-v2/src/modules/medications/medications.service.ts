import { and, eq, isNull } from 'drizzle-orm';
import { evaluateMedicationSafety, type MedicationSlotInput } from '@medcare/care-engine';
import { getDb } from '../../db';
import { caregiverAlerts, patientDiseases, patientAllergies, medications, medicationTimeSlots, adherenceLogs } from '../../db/schema';
import { medicationRepository } from './medications.repository';
import { getPharmacologyProvider } from './pharmacology.provider';
import { authRepository } from '../auth/auth.repository';
import { getLocalClock } from '../../shared/timezone';
import type { CreateMedicationInput, ConfirmIntakeInput } from '../../shared/schemas/medication.schema';

async function getPatientTodayStr(patientUsername: string): Promise<string> {
  const patient = await authRepository.findByPatientUsername(patientUsername);
  return getLocalClock(new Date(), patient?.timezone).dateStr;
}

export const medicationsService = {
  async getMedications(patientUsername: string) {
    if (!patientUsername?.trim()) return [];
    return medicationRepository.findByPatient(patientUsername.trim().toLowerCase());
  },

  async addMedication(input: CreateMedicationInput) {
    const username = input.patientUsername.trim().toLowerCase();

    // Resolve prescribing doctor if not provided — use patient's primary doctor
    let doctor = input.prescribedByDoctor?.trim() || '';
    if (!doctor) {
      const patient = await authRepository.findByPatientUsername(username);
      if (patient?.assignedDoctorName) {
        doctor = patient.assignedDoctorName;
      }
    }
    if (!doctor) doctor = 'Attending Physician';

    const pillsRemaining = input.pillsRemaining ?? input.totalPills ?? 30;
    const today = await getPatientTodayStr(username);
    const db = getDb();

    // Atomic transaction: medication + time slots + today's pending adherence logs
    const med = await db.transaction(async (tx) => {
      const [createdMed] = await tx
        .insert(medications)
        .values({
          patientUsername: username,
          prescribedByDoctor: doctor,
          name: input.name,
          dosage: input.dosage,
          category: input.category,
          instructions: input.instructions,
          mealRelation: input.mealRelation as 'Before Meal' | 'After Meal' | 'With Meal' | 'Empty Stomach' | 'Anytime',
          totalPills: input.totalPills,
          pillsRemaining,
          refillThreshold: input.refillThreshold,
          criticality: input.criticality as 'low' | 'medium' | 'high' | 'critical',
          nfcCode: input.nfcCode,
          color: input.color,
          shape: input.shape,
          overrideReason: input.overrideReason ?? null,
          active: true,
        })
        .returning();

      const slotRecords = await tx
        .insert(medicationTimeSlots)
        .values(
          input.timeSlots.map((ts) => ({
            medicationId: createdMed!.id,
            slot: ts.slot as 'Morning' | 'Afternoon' | 'Evening' | 'Night',
            time: ts.time,
          })),
        )
        .returning();

      for (const ts of input.timeSlots) {
        await tx
          .insert(adherenceLogs)
          .values({
            patientUsername: username,
            medicationId: createdMed!.id,
            medicationName: createdMed!.name,
            scheduledTime: ts.time,
            slot: ts.slot as 'Morning' | 'Afternoon' | 'Evening' | 'Night',
            date: today,
            status: 'pending',
          })
          .onConflictDoNothing();
      }

      return { ...createdMed!, timeSlots: slotRecords };
    });

    return med;
  },

  async confirmIntake(medicationId: string, input: ConfirmIntakeInput) {
    const med = await medicationRepository.findById(medicationId);
    if (!med || !med.active) {
      throw Object.assign(new Error('Medication not found.'), { statusCode: 404 });
    }

    if (
      (input.confirmationMethod === 'nfc' || input.confirmationMethod === 'barcode') &&
      input.nfcTag &&
      input.nfcTag.trim().toUpperCase() !== med.nfcCode.trim().toUpperCase()
    ) {
      throw Object.assign(
        new Error(`Bottle tag mismatch for ${med.name}. Please scan the correct medication bottle.`),
        { statusCode: 400 },
      );
    }

    const today = await getPatientTodayStr(med.patientUsername);
    const targetSlot = input.slot ?? med.timeSlots[0]?.slot ?? 'Morning';
    if (med.timeSlots.length > 0 && !med.timeSlots.some((s) => s.slot === targetSlot)) {
      throw Object.assign(
        new Error(`Slot "${targetSlot}" is not scheduled for ${med.name}.`),
        { statusCode: 400 },
      );
    }

    // Find or create adherence log for this med/slot/date
    let log = await medicationRepository.findAdherenceLog(medicationId, today, targetSlot);

    if (log && log.status === 'taken') {
      return {
        success: true,
        alreadyTaken: true,
        message: `${targetSlot} dose of ${med.name} was already confirmed today.`,
        medication: med,
        log,
      };
    }

    if (log) {
      log = await medicationRepository.updateAdherenceLog(log.id, {
        status: 'taken',
        confirmedAt: new Date(),
        confirmationMethod: input.confirmationMethod as 'nfc' | 'manual' | 'barcode' | 'voice' | 'caregiver_override',
        nfcTagUsed: input.nfcTag ?? med.nfcCode,
        notes: input.notes ?? 'Confirmed by patient',
      });
    } else {
      log = await medicationRepository.createAdherenceLog({
        patientUsername: med.patientUsername,
        medicationId: med.id,
        medicationName: med.name,
        scheduledTime: med.timeSlots.find(s => s.slot === targetSlot)?.time ?? '08:00 AM',
        slot: targetSlot as 'Morning' | 'Afternoon' | 'Evening' | 'Night',
        date: today,
        status: 'taken',
        confirmedAt: new Date(),
        confirmationMethod: input.confirmationMethod as 'nfc' | 'manual' | 'barcode' | 'voice' | 'caregiver_override',
        nfcTagUsed: input.nfcTag ?? med.nfcCode,
        notes: input.notes ?? 'Confirmed by patient',
      });
    }

    // Decrement pill count
    const newPillsRemaining = Math.max(0, (med.pillsRemaining ?? 0) - 1);
    await medicationRepository.update(medicationId, { pillsRemaining: newPillsRemaining });

    // Check refill threshold — deduplicate so repeated doses update the existing open REFILL_NEEDED alert
    if (newPillsRemaining <= (med.refillThreshold ?? 7)) {
      const db = getDb();
      const [openRefill] = await db
        .select({ id: caregiverAlerts.id })
        .from(caregiverAlerts)
        .where(and(
          eq(caregiverAlerts.patientUsername, med.patientUsername),
          eq(caregiverAlerts.triggerType, 'REFILL_NEEDED'),
          eq(caregiverAlerts.medicationName, med.name),
          isNull(caregiverAlerts.resolvedAt),
        ))
        .limit(1);

      const refillMsg = `${med.name} is running low (${newPillsRemaining} pills remaining for ${med.patientUsername}). Please order a refill.`;
      if (openRefill) {
        await db
          .update(caregiverAlerts)
          .set({ message: refillMsg })
          .where(eq(caregiverAlerts.id, openRefill.id));
      } else {
        await medicationRepository.createCaregiverAlert({
          patientUsername: med.patientUsername,
          title: `Refill Reminder: ${med.name}`,
          message: refillMsg,
          severity: 'MEDIUM',
          alertStrategy: 'GROUP',
          triggerType: 'REFILL_NEEDED',
          medicationName: med.name,
        });
      }
    }

    return {
      success: true,
      message: `Intake confirmed for ${med.name}`,
      medication: { ...med, pillsRemaining: newPillsRemaining },
      log,
    };
  },

  async refillMedication(medicationId: string, amount: number = 30) {
    const med = await medicationRepository.findById(medicationId);
    if (!med) {
      throw Object.assign(new Error('Medication not found.'), { statusCode: 404 });
    }

    const newPillsRemaining = (med.pillsRemaining ?? 0) + amount;
    const updated = await medicationRepository.update(medicationId, {
      pillsRemaining: newPillsRemaining,
    });

    if (newPillsRemaining > (med.refillThreshold ?? 7)) {
      const db = getDb();
      await db
        .update(caregiverAlerts)
        .set({ resolvedAt: new Date(), resolvedBy: 'system:refilled', acknowledged: true })
        .where(and(
          eq(caregiverAlerts.patientUsername, med.patientUsername),
          eq(caregiverAlerts.triggerType, 'REFILL_NEEDED'),
          eq(caregiverAlerts.medicationName, med.name),
          isNull(caregiverAlerts.resolvedAt),
        ));
    }

    return { success: true, medication: { ...med, ...updated } };
  },

  async checkInteractions(
    patientUsername: string,
    medicationName: string,
    candidateTimeSlots?: MedicationSlotInput[],
    candidateDosage?: string,
    excludeMedicationId?: string,
  ) {
    const normalized = patientUsername.trim().toLowerCase();
    const provider = getPharmacologyProvider();

    const [activeAll, patient, candidateInfo] = await Promise.all([
      medicationRepository.findByPatient(normalized),
      authRepository.findByPatientUsername(normalized),
      provider.lookupDrug(medicationName),
    ]);
    const active = excludeMedicationId
      ? activeAll.filter((m) => m.id !== excludeMedicationId)
      : activeAll;

    const db = getDb();
    const [diseases, allergies, activeInfos] = await Promise.all([
      patient
        ? db.select({ diseaseName: patientDiseases.diseaseName, severity: patientDiseases.severity })
            .from(patientDiseases)
            .where(eq(patientDiseases.patientId, patient.id))
        : Promise.resolve([]),
      patient
        ? db.select({ allergen: patientAllergies.allergen, reaction: patientAllergies.reaction, severity: patientAllergies.severity })
            .from(patientAllergies)
            .where(eq(patientAllergies.patientId, patient.id))
        : Promise.resolve([]),
      Promise.all(active.map((m) => provider.lookupDrug(m.name))),
    ]);

    const clinicalProfile = patient
      ? { age: patient.age ?? null, weightKg: patient.weightKg ?? null, egfr: patient.egfr ?? null }
      : null;

    const safety = evaluateMedicationSafety({
      candidateDrug: medicationName,
      candidateDosage: candidateDosage ?? null,
      candidateGenericIngredients: candidateInfo.genericIngredients,
      candidateTimeSlots: candidateTimeSlots ?? [],
      activeMedications: active.map((m, idx) => ({
        name: m.name,
        dosage: m.dosage,
        genericIngredients: activeInfos[idx]?.genericIngredients ?? [],
        timeSlots: m.timeSlots.map((ts) => ({ slot: ts.slot, time: ts.time })),
      })),
      diseases,
      allergies,
      clinicalProfile,
      fdaLabel:
        candidateInfo.drugInteractionsText || candidateInfo.contraindicationsText || candidateInfo.boxedWarningText
          ? {
              drugInteractionsText: candidateInfo.drugInteractionsText,
              contraindicationsText: candidateInfo.contraindicationsText,
              boxedWarningText: candidateInfo.boxedWarningText,
              source: candidateInfo.source.includes('openfda') ? 'OpenFDA Drug Label' : candidateInfo.source,
            }
          : null,
    });

    return {
      medicationName,
      activeCount: active.length,
      diseaseCount: diseases.length,
      allergyCount: allergies.length,
      normalizedDrug: {
        rxcui: candidateInfo.rxcui,
        genericIngredients: candidateInfo.genericIngredients,
        source: candidateInfo.source,
        fromCache: candidateInfo.fromCache,
      },
      clinicalProfile,
      hasHighSeverity: safety.hasHighSeverity,
      hasAllergyConflict: safety.hasAllergyConflict,
      summaryCounts: safety.summaryCounts,
      warnings: safety.warnings,
    };
  },

  async snoozeDose(medicationId: string, slot: 'Morning' | 'Afternoon' | 'Evening' | 'Night', minutes = 30) {
    const med = await medicationRepository.findById(medicationId);
    if (!med || !med.active) {
      throw Object.assign(new Error('Medication not found.'), { statusCode: 404 });
    }
    if (med.timeSlots.length > 0 && !med.timeSlots.some((s) => s.slot === slot)) {
      throw Object.assign(new Error(`Slot "${slot}" is not scheduled for ${med.name}.`), { statusCode: 400 });
    }
    const today = await getPatientTodayStr(med.patientUsername);
    const snoozedUntil = new Date(Date.now() + minutes * 60_000);
    const existingLog = await medicationRepository.findAdherenceLog(medicationId, today, slot);
    if (existingLog && existingLog.status !== 'pending') {
      throw Object.assign(
        new Error(`Only pending doses can be snoozed (current status: ${existingLog.status}).`),
        { statusCode: 400 },
      );
    }
    let log;
    if (existingLog) {
      log = await medicationRepository.updateAdherenceLog(existingLog.id, {
        status: 'pending',
        snoozedUntil,
        notes: `Snoozed for ${minutes} min`,
      });
    } else {
      log = await medicationRepository.createAdherenceLog({
        patientUsername: med.patientUsername,
        medicationId: med.id,
        medicationName: med.name,
        scheduledTime: med.timeSlots.find(s => s.slot === slot)?.time ?? '08:00 AM',
        slot,
        date: today,
        status: 'pending',
        snoozedUntil,
        notes: `Snoozed for ${minutes} min`,
      });
    }
    return { success: true, snoozedUntil: snoozedUntil.toISOString(), minutes, log, medication: med };
  },

  async skipDose(medicationId: string, slot: 'Morning' | 'Afternoon' | 'Evening' | 'Night', reason: string) {
    const med = await medicationRepository.findById(medicationId);
    if (!med || !med.active) {
      throw Object.assign(new Error('Medication not found.'), { statusCode: 404 });
    }
    if (med.timeSlots.length > 0 && !med.timeSlots.some((s) => s.slot === slot)) {
      throw Object.assign(new Error(`Slot "${slot}" is not scheduled for ${med.name}.`), { statusCode: 400 });
    }
    const today = await getPatientTodayStr(med.patientUsername);
    const existingLog = await medicationRepository.findAdherenceLog(medicationId, today, slot);
    if (existingLog && existingLog.status === 'taken') {
      throw Object.assign(new Error('Cannot skip a dose that has already been taken.'), { statusCode: 400 });
    }
    const cleanReason = reason.trim();
    let log;
    if (existingLog) {
      log = await medicationRepository.updateAdherenceLog(existingLog.id, {
        status: 'skipped',
        skipReason: cleanReason,
        snoozedUntil: null,
        notes: `Skipped: ${cleanReason}`,
      });
    } else {
      log = await medicationRepository.createAdherenceLog({
        patientUsername: med.patientUsername,
        medicationId: med.id,
        medicationName: med.name,
        scheduledTime: med.timeSlots.find(s => s.slot === slot)?.time ?? '08:00 AM',
        slot,
        date: today,
        status: 'skipped',
        skipReason: cleanReason,
        notes: `Skipped: ${cleanReason}`,
      });
    }
    return { success: true, reason: cleanReason, log, medication: med };
  },

  async deleteMedication(medicationId: string) {
    await medicationRepository.softDelete(medicationId);
    return { message: 'Medication removed successfully.' };
  },
};
