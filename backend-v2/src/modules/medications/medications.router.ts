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
import { parsePrescriptionLabel } from './labelParser';
import { notificationsService } from '../notifications/notifications.service';
import { getDb } from '../../db';
import { caregiverAlerts, careHandoffs, medications, sideEffectReports, users } from '../../db/schema';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';

const router = Router();

const patientQuerySchema = z.object({ patientUsername: z.string().optional() });
const parseLabelSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase(),
  labelText: z.string().trim().min(2, 'Label text is required').max(2000),
});
const verifyMedSchema = z.object({
  note: z.string().trim().max(300).optional(),
});
const reportSideEffectSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase().optional(),
  symptom: z.string().trim().min(2, 'Symptom is required').max(120),
  severity: z.enum(['Mild', 'Moderate', 'Severe']),
  medicationId: z.string().uuid().optional(),
  notes: z.string().trim().max(400).optional(),
});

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

// ─── Phase 22: Medication Side-Effect Quick Reporter ─────────────────────────

// GET /api/v1/medications/side-effects?patientUsername=john
router.get('/side-effects', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins do not have access to individual patient side-effect reports.' });
      return;
    }
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const rows = await db
      .select()
      .from(sideEffectReports)
      .where(eq(sideEffectReports.patientUsername, target))
      .orderBy(desc(sideEffectReports.createdAt))
      .limit(30);
    res.json(rows);
  } catch (err) { next(err); }
});

// POST /api/v1/medications/side-effects — 2-tap side-effect log with automatic 14-day recent-med correlation
router.post('/side-effects', authenticate, validate(reportSideEffectSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins cannot submit individual clinical side-effect reports.' });
      return;
    }
    const body = req.body as z.infer<typeof reportSideEffectSchema>;
    const target = (body.patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    let linkedMedicationId: string | null = null;
    let linkedMedicationName: string | null = null;
    let isRecentMedChange = false;

    if (body.medicationId) {
      const [med] = await db
        .select()
        .from(medications)
        .where(and(eq(medications.id, body.medicationId), eq(medications.patientUsername, target)))
        .limit(1);
      if (med) {
        linkedMedicationId = med.id;
        linkedMedicationName = `${med.name} ${med.dosage}`.trim();
        isRecentMedChange = med.createdAt >= fourteenDaysAgo || med.updatedAt >= fourteenDaysAgo;
      }
    } else {
      // Auto-correlate with the most recently added/updated active medication within last 14 days
      const activeMeds = await db
        .select()
        .from(medications)
        .where(and(eq(medications.patientUsername, target), eq(medications.active, true)))
        .orderBy(desc(medications.updatedAt))
        .limit(5);
      const recent = activeMeds.find((m) => m.createdAt >= fourteenDaysAgo || m.updatedAt >= fourteenDaysAgo);
      if (recent) {
        linkedMedicationId = recent.id;
        linkedMedicationName = `${recent.name} ${recent.dosage}`.trim();
        isRecentMedChange = true;
      }
    }

    const [report] = await db
      .insert(sideEffectReports)
      .values({
        patientUsername: target,
        reportedByUserId: req.user!.userId,
        reportedByRole: req.user!.role,
        symptom: body.symptom,
        severity: body.severity,
        linkedMedicationId,
        linkedMedicationName,
        isRecentMedChange,
        notes: body.notes ?? null,
      })
      .returning();

    await recordClinicalEvent(
      target,
      'SIDE_EFFECT_REPORTED',
      { role: req.user!.role, id: req.user!.userId },
      {
        reportId: report!.id,
        symptom: body.symptom,
        severity: body.severity,
        linkedMedicationName,
        isRecentMedChange,
      },
    );

    // Severe side effects immediately raise a HIGH alert to caregivers & assigned doctor
    let alert = null;
    if (body.severity === 'Severe') {
      const medClause = linkedMedicationName ? ` (possibly linked to ${linkedMedicationName})` : '';
      const title = `Severe side effect reported: ${body.symptom}`;
      const message = `${target} reported severe ${body.symptom}${medClause}.${body.notes ? ` Note: ${body.notes}` : ''} Please check on patient and review regimen.`;
      const [insertedAlert] = await db
        .insert(caregiverAlerts)
        .values({
          patientUsername: target,
          title,
          message,
          severity: 'HIGH',
          alertStrategy: 'SEND',
          triggerType: 'WELLNESS_SYMPTOM_ALERT',
          medicationName: linkedMedicationName,
          elderlyName: target,
          mlConfidence: 1.0,
          mlReasoning: 'Deterministic clinical rule engine: severe medication side effect always sends immediately (ML bypassed).',
        })
        .returning();
      alert = insertedAlert ?? null;
      const { caregivers, doctors } = await notificationsService.recipientsForPatient(target);
      await notificationsService.sendToUsers(caregivers, { title, body: message, channel: 'caregiver', alertId: alert?.id, data: { patient: target, severity: 'HIGH' } });
      await notificationsService.sendToUsers(doctors, { title, body: message, channel: 'clinical', alertId: alert?.id, data: { patient: target, severity: 'HIGH' } });
    }

    res.status(201).json({ success: true, report, alert });
  } catch (err) { next(err); }
});

// POST /api/v1/medications/side-effects/:id/review — Doctor marks a side-effect report reviewed
router.post('/side-effects/:id/review', authenticate, authorize('doctor'), validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(sideEffectReports)
      .where(eq(sideEffectReports.id, req.params['id'] as string))
      .limit(1);
    if (!existing) { res.status(404).json({ error: 'Side-effect report not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);

    const [doc] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const reviewer = doc?.name ? `Dr. ${doc.name}` : req.user!.email;

    const [updated] = await db
      .update(sideEffectReports)
      .set({ reviewedByDoctor: reviewer, reviewedAt: new Date() })
      .where(eq(sideEffectReports.id, existing.id))
      .returning();

    await recordClinicalEvent(
      existing.patientUsername,
      'SIDE_EFFECT_REVIEWED',
      { role: req.user!.role, id: req.user!.userId },
      { reportId: existing.id, symptom: existing.symptom, reviewer },
    );
    await recordAuditLog({ action: 'SIDE_EFFECT_REVIEWED', resourceType: 'side_effect_report', resourceId: existing.id, req });
    res.json({ success: true, report: updated });
  } catch (err) { next(err); }
});

// POST /api/v1/medications/parse-label — Phase 21 prescription/bottle label OCR text parser + live safety pre-check
router.post('/parse-label', authenticate, validate(parseLabelSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername, labelText } = req.body as { patientUsername: string; labelText: string };
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);

    const parsed = parsePrescriptionLabel(labelText);
    let safety = null;
    if (parsed.medicationName.length >= 2) {
      const check = await medicationsService.checkInteractions(
        patientUsername,
        parsed.medicationName,
        parsed.timeSlots,
        parsed.dosage,
      );
      const isCaregiver = req.user!.role === 'caregiver';
      safety = {
        ...check,
        caregiverBlocked: isCaregiver && check.hasHighSeverity,
        requiresOverrideReason: !isCaregiver && check.hasHighSeverity,
      };
    }

    res.json({ parsed, safety });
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

// POST /api/v1/medications/:id/verify — Phase 21: Doctor verifies a caregiver OTC or flagged medication
router.post('/:id/verify', authenticate, authorize('doctor'), validateUuidParam(), validate(verifyMedSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);

    const db = getDb();
    const [doc] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const reviewer = doc?.name ? `Dr. ${doc.name}` : req.user!.email;
    const note = (req.body.note as string | undefined)?.trim();

    const [updated] = await db
      .update(medications)
      .set({
        doctorReviewedAt: new Date(),
        doctorReviewedBy: reviewer,
        ...(note ? { overrideReason: existing.overrideReason ? `${existing.overrideReason} | Verified: ${note}` : `Verified: ${note}` } : {}),
        updatedAt: new Date(),
      })
      .where(eq(medications.id, existing.id))
      .returning();

    await recordClinicalEvent(
      existing.patientUsername,
      'MEDICATION_DOCTOR_VERIFIED',
      { role: req.user!.role, id: req.user!.userId },
      { medicationId: existing.id, medicationName: existing.name, reviewer, note },
    );
    await recordAuditLog({ action: 'MEDICATION_VERIFIED', resourceType: 'medication', resourceId: existing.id, req });
    res.json({ success: true, medication: updated });
  } catch (err) { next(err); }
});

// POST /api/v1/medications/:id/refill
router.post('/:id/refill', authenticate, authorize('doctor', 'caregiver', 'hospital_admin'), validateUuidParam(), validate(refillSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await medicationRepository.findById(req.params['id'] as string);
    if (!existing || !existing.active) { res.status(404).json({ error: 'Medication not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    const result = await medicationsService.refillMedication(existing.id, req.body.amount);
    // Phase 23: Post automatic Care Circle handoff note so other caregivers see the refill was restocked
    try {
      const db = getDb();
      const [actor] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
      await db.insert(careHandoffs).values({
        patientUsername: existing.patientUsername,
        authorUserId: req.user!.userId,
        authorName: actor?.name ?? req.user!.email,
        authorRole: req.user!.role,
        message: `Restocked ${existing.name} (${existing.dosage}) +${req.body.amount} pills`,
      });
    } catch { /* non-blocking handoff sync */ }
    res.json(result);
  } catch (err) { next(err); }
});

export default router;
