import { Router, Request, Response, NextFunction } from 'express';
import { medicationsService } from './medications.service';
import { claimClientAction, releaseClientAction } from '../../shared/clientAction';
import { coordinator, recordClinicalEvent } from '../coordinator/coordinator.service';
import { careCircleService } from '../care-circle/care-circle.service';
import { authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { validateUuidParam } from '../../middleware/validateUuid';
import { recordAuditLog } from '../../shared/audit';
import {
  createMedicationSchema, updateMedicationSchema, confirmIntakeSchema, refillSchema,
  checkInteractionsSchema, snoozeDoseSchema, skipDoseSchema,
} from '../../shared/schemas/medication.schema';
import { medicationRepository } from './medications.repository';
import { z } from 'zod';

const router = Router();

const patientQuerySchema = z.object({ patientUsername: z.string().optional() });

// GET /api/v1/medications?patientUsername=john
router.get('/', authenticate, validate(patientQuerySchema, 'query'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername } = req.query as { patientUsername?: string };
    const targetUsername = patientUsername || req.user!.patientUsername || '';
    await careCircleService.assertCanAccessPatient(req.user!, targetUsername);
    const meds = await medicationsService.getMedications(targetUsername);
    res.json(meds);
  } catch (err) { next(err); }
});

// POST /api/v1/medications/check-interactions — check drug–drug, allergy, disease & timing safety before prescribing/adding OTC
router.post('/check-interactions', authenticate, validate(checkInteractionsSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await careCircleService.assertCanAccessPatient(req.user!, req.body.patientUsername);
    const result = await medicationsService.checkInteractions(
      req.body.patientUsername,
      req.body.medicationName,
      req.body.timeSlots,
      req.body.dosage,
    );
    const isCaregiver = req.user!.role === 'caregiver';
    res.json({
      ...result,
      caregiverBlocked: isCaregiver && result.hasHighSeverity,
      requiresOverrideReason: !isCaregiver && result.hasHighSeverity,
    });
  } catch (err) { next(err); }
});

async function evaluateAndEnforceSafety(
  req: Request,
  res: Response,
  params: {
    patientUsername: string;
    medicationName: string;
    timeSlots?: Array<{ slot: 'Morning' | 'Afternoon' | 'Evening' | 'Night'; time: string }>;
    dosage?: string;
    overrideReason?: string;
    excludeMedicationId?: string;
  },
) {
  const safety = await medicationsService.checkInteractions(
    params.patientUsername,
    params.medicationName,
    params.timeSlots,
    params.dosage,
    params.excludeMedicationId,
  );

  if (safety.hasHighSeverity) {
    const highWarnings = safety.warnings.filter((w) => w.severity === 'HIGH');

    if (req.user!.role === 'caregiver') {
      await recordAuditLog({ action: 'MEDICATION_SAFETY_BLOCKED', resourceType: 'medication', resourceId: params.excludeMedicationId ?? params.patientUsername, req });
      await recordClinicalEvent(
        params.patientUsername,
        'MEDICATION_SAFETY_BLOCKED',
        { role: req.user!.role, id: req.user!.userId },
        {
          medicationName: params.medicationName,
          blockedWarnings: highWarnings.map((w) => ({ type: w.type, summary: w.summary })),
        },
      );
      res.status(422).json({
        error: 'High-severity medication safety conflict detected. Assigned doctor approval is required before adding or modifying this medication.',
        code: 'DOCTOR_APPROVAL_REQUIRED',
        requiresDoctorApproval: true,
        warnings: safety.warnings,
        summaryCounts: safety.summaryCounts,
      });
      return null;
    }

    const reason = params.overrideReason?.trim();
    if (!reason || reason.length < 5) {
      res.status(422).json({
        error: 'High-severity medication safety warning detected. Provide a clinical override rationale (at least 5 characters) to proceed.',
        code: 'OVERRIDE_REASON_REQUIRED',
        requiresOverrideReason: true,
        warnings: safety.warnings,
        summaryCounts: safety.summaryCounts,
      });
      return null;
    }
  }

  return safety;
}

// POST /api/v1/medications — Doctor or caregiver prescribes (with role-gated safety policy)
router.post('/', authenticate, authorize('doctor', 'caregiver', 'hospital_admin'), validate(createMedicationSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await careCircleService.assertCanAccessPatient(req.user!, req.body.patientUsername);
    const safety = await evaluateAndEnforceSafety(req, res, {
      patientUsername: req.body.patientUsername,
      medicationName: req.body.name,
      timeSlots: req.body.timeSlots,
      dosage: req.body.dosage,
      overrideReason: req.body.overrideReason,
    });
    if (!safety) return;

    const med = await medicationsService.addMedication(req.body);
    await recordAuditLog({ action: 'MEDICATION_CREATED', resourceType: 'medication', resourceId: med.id, req });

    if (safety.hasHighSeverity && req.body.overrideReason) {
      await recordAuditLog({ action: 'MEDICATION_SAFETY_OVERRIDE', resourceType: 'medication', resourceId: med.id, req });
      await recordClinicalEvent(
        req.body.patientUsername,
        'MEDICATION_SAFETY_OVERRIDE',
        { role: req.user!.role, id: req.user!.userId },
        {
          medicationId: med.id,
          medicationName: med.name,
          overrideReason: req.body.overrideReason,
          overriddenWarnings: safety.warnings
            .filter((w) => w.severity === 'HIGH')
            .map((w) => ({ type: w.type, summary: w.summary })),
        },
      );
    }

    res.status(201).json({ ...med, interactions: safety.warnings, safetySummary: safety.summaryCounts });
  } catch (err) { next(err); }
});

// PUT /api/v1/medications/:id — Enforces same Phase 15/16 safety policy when name or dosage changes
router.put('/:id', authenticate, authorize('doctor', 'caregiver', 'hospital_admin'), validateUuidParam(), validate(updateMedicationSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);

    const nameChanged = req.body.name !== undefined && req.body.name.trim().toLowerCase() !== existing.name.trim().toLowerCase();
    const dosageChanged = req.body.dosage !== undefined && req.body.dosage.trim() !== existing.dosage.trim();

    let safety: Awaited<ReturnType<typeof medicationsService.checkInteractions>> | null = null;
    if (nameChanged || dosageChanged) {
      safety = await evaluateAndEnforceSafety(req, res, {
        patientUsername: existing.patientUsername,
        medicationName: req.body.name ?? existing.name,
        timeSlots: existing.timeSlots.map((ts) => ({ slot: ts.slot, time: ts.time })),
        dosage: req.body.dosage ?? existing.dosage,
        overrideReason: req.body.overrideReason,
        excludeMedicationId: existing.id,
      });
      if (!safety) return;
    }

    const updated = await medicationRepository.update(existing.id, req.body);
    await recordAuditLog({ action: 'MEDICATION_UPDATED', resourceType: 'medication', resourceId: existing.id, req });

    if (safety?.hasHighSeverity && req.body.overrideReason) {
      await recordAuditLog({ action: 'MEDICATION_SAFETY_OVERRIDE', resourceType: 'medication', resourceId: existing.id, req });
      await recordClinicalEvent(
        existing.patientUsername,
        'MEDICATION_SAFETY_OVERRIDE',
        { role: req.user!.role, id: req.user!.userId },
        {
          medicationId: existing.id,
          medicationName: req.body.name ?? existing.name,
          overrideReason: req.body.overrideReason,
          overriddenWarnings: safety.warnings
            .filter((w) => w.severity === 'HIGH')
            .map((w) => ({ type: w.type, summary: w.summary })),
        },
      );
    }

    res.json({
      ...updated,
      ...(safety ? { interactions: safety.warnings, safetySummary: safety.summaryCounts } : {}),
    });
  } catch (err) { next(err); }
});

// DELETE /api/v1/medications/:id
router.delete('/:id', authenticate, authorize('doctor', 'caregiver', 'hospital_admin'), validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    const result = await medicationsService.deleteMedication(existing.id);
    await recordAuditLog({ action: 'MEDICATION_DELETED', resourceType: 'medication', resourceId: existing.id, req });
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/v1/medications/:id/confirm
router.post('/:id/confirm', authenticate, validateUuidParam(), validate(confirmIntakeSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    // Offline-queue retries carry X-Client-Uuid; a replay must not double-count the dose.
    if (!(await claimClientAction(req, 'dose_confirm'))) { res.json({ success: true, duplicate: true }); return; }
    let result;
    try {
      result = await medicationsService.confirmIntake(existing.id, req.body);
    } catch (writeErr) {
      await releaseClientAction(req);
      throw writeErr;
    }
    await coordinator.handleEvent(result.medication.patientUsername, 'DOSE_CONFIRMED', { role: req.user!.role, id: req.user!.userId });
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/v1/medications/:id/snooze — patient delays a pending dose reminder
router.post('/:id/snooze', authenticate, validateUuidParam(), validate(snoozeDoseSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    const result = await medicationsService.snoozeDose(existing.id, req.body.slot, req.body.minutes);
    await recordClinicalEvent(existing.patientUsername, 'DOSE_SNOOZED', { role: req.user!.role, id: req.user!.userId }, {
      medicationName: existing.name, slot: req.body.slot, minutes: req.body.minutes, snoozedUntil: result.snoozedUntil,
    });
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/v1/medications/:id/skip — structured skip with reason (prevents false non-adherence alert)
router.post('/:id/skip', authenticate, validateUuidParam(), validate(skipDoseSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    const result = await medicationsService.skipDose(existing.id, req.body.slot, req.body.reason);
    await coordinator.handleEvent(existing.patientUsername, 'DOSE_SKIPPED', { role: req.user!.role, id: req.user!.userId }, {
      medicationName: existing.name, slot: req.body.slot, reason: result.reason,
    });
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/v1/medications/:id/refill
router.post('/:id/refill', authenticate, authorize('doctor', 'caregiver', 'hospital_admin'), validateUuidParam(), validate(refillSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    const result = await medicationsService.refillMedication(existing.id, req.body.amount);
    res.json(result);
  } catch (err) { next(err); }
});

export default router;
