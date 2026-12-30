import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { getDb } from '../../db';
import {
  adherenceLogs,
  appointments,
  clinicalNotes,
  medications,
  medicationTimeSlots,
  patientAllergies,
  patientDiseases,
  patientDocuments,
  riskAssessments,
  users,
  wellnessCheckins,
} from '../../db/schema';
import { authenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { validateUuidParam } from '../../middleware/validateUuid';
import { careCircleService } from '../care-circle/care-circle.service';
import { recordClinicalEvent } from '../coordinator/coordinator.service';
import { recordAuditLog } from '../../shared/audit';
import { getLocalClock, shiftDateStr } from '../../shared/timezone';

const router = Router();

// ─── Schemas ──────────────────────────────────────────────────────────────────

const createAppointmentSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase(),
  title: z.string().trim().min(2, 'Appointment title is required').max(150),
  doctorName: z.string().trim().max(120).optional(),
  location: z.string().trim().max(200).optional(),
  scheduledAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid ISO scheduledAt timestamp'),
  notes: z.string().trim().max(500).optional(),
});

const updateAppointmentSchema = z.object({
  title: z.string().trim().min(2).max(150).optional(),
  doctorName: z.string().trim().max(120).optional(),
  location: z.string().trim().max(200).optional(),
  scheduledAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid ISO scheduledAt timestamp').optional(),
  notes: z.string().trim().max(500).optional(),
  status: z.enum(['scheduled', 'completed', 'cancelled']).optional(),
}).strict();

const ALLOWED_DOCUMENT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const;

const createDocumentSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase(),
  title: z.string().trim().min(2, 'Document title is required').max(160),
  category: z.enum(['Prescription', 'Lab Report', 'Discharge Summary', 'Imaging', 'Other']).optional().default('Lab Report'),
  mimeType: z.enum(ALLOWED_DOCUMENT_MIME_TYPES).optional().default('image/jpeg'),
  contentBase64: z.string().max(3_000_000, 'Attachment exceeds maximum 2MB size').optional(),
  fileUrl: z
    .string()
    .url('Invalid URL')
    .max(500)
    .refine((u) => /^https?:\/\//i.test(u), 'Only http:// and https:// document links are allowed')
    .optional(),
  notes: z.string().trim().max(500).optional(),
});

// ─── Follow-up Appointments ───────────────────────────────────────────────────

// GET /api/v1/records/appointments?patientUsername=john
router.get('/appointments', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const rows = await db
      .select()
      .from(appointments)
      .where(eq(appointments.patientUsername, target))
      .orderBy(asc(appointments.scheduledAt));
    res.json(rows);
  } catch (err) { next(err); }
});

// POST /api/v1/records/appointments
router.post('/appointments', authenticate, validate(createAppointmentSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername, title, doctorName, location, scheduledAt, notes } = req.body;
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);

    const db = getDb();
    const [created] = await db
      .insert(appointments)
      .values({
        patientUsername,
        title,
        doctorName: doctorName ?? null,
        location: location ?? null,
        scheduledAt: new Date(scheduledAt),
        notes: notes ?? null,
        status: 'scheduled',
        createdByUserId: req.user!.userId,
      })
      .returning();

    await recordClinicalEvent(
      patientUsername,
      'APPOINTMENT_SCHEDULED',
      { role: req.user!.role, id: req.user!.userId },
      { appointmentId: created!.id, title, scheduledAt },
    );
    await recordAuditLog({ action: 'APPOINTMENT_CREATED', resourceType: 'appointment', resourceId: created!.id, req });
    res.status(201).json({ success: true, appointment: created });
  } catch (err) { next(err); }
});

// PATCH /api/v1/records/appointments/:id
router.patch('/appointments/:id', authenticate, validateUuidParam(), validate(updateAppointmentSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [existing] = await db.select().from(appointments).where(eq(appointments.id, req.params['id'] as string)).limit(1);
    if (!existing) { res.status(404).json({ error: 'Appointment not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);

    const { scheduledAt, ...rest } = req.body as Record<string, unknown>;
    const [updated] = await db
      .update(appointments)
      .set({
        ...rest,
        ...(typeof scheduledAt === 'string' ? { scheduledAt: new Date(scheduledAt) } : {}),
      })
      .where(eq(appointments.id, existing.id))
      .returning();
    res.json({ success: true, appointment: updated });
  } catch (err) { next(err); }
});

// DELETE /api/v1/records/appointments/:id
router.delete('/appointments/:id', authenticate, validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [existing] = await db.select().from(appointments).where(eq(appointments.id, req.params['id'] as string)).limit(1);
    if (!existing) { res.status(404).json({ error: 'Appointment not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);

    await db.delete(appointments).where(eq(appointments.id, existing.id));
    res.json({ success: true });
  } catch (err) { next(err); }
});

// ─── Patient Documents (Prescription / Lab Vault) ─────────────────────────────

// GET /api/v1/records/documents?patientUsername=john (lightweight metadata list)
router.get('/documents', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const rows = await db
      .select({
        id: patientDocuments.id,
        patientUsername: patientDocuments.patientUsername,
        title: patientDocuments.title,
        category: patientDocuments.category,
        mimeType: patientDocuments.mimeType,
        fileUrl: patientDocuments.fileUrl,
        notes: patientDocuments.notes,
        uploadedByName: patientDocuments.uploadedByName,
        createdAt: patientDocuments.createdAt,
        hasInlineContent: sql<boolean>`(${patientDocuments.contentBase64} IS NOT NULL AND length(${patientDocuments.contentBase64}) > 0)`,
      })
      .from(patientDocuments)
      .where(eq(patientDocuments.patientUsername, target))
      .orderBy(desc(patientDocuments.createdAt))
      .limit(50);

    res.json(rows.map((r) => ({ ...r, hasInlineContent: Boolean(r.hasInlineContent) })));
  } catch (err) { next(err); }
});

// GET /api/v1/records/documents/:id (full document payload)
router.get('/documents/:id', authenticate, validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [doc] = await db.select().from(patientDocuments).where(eq(patientDocuments.id, req.params['id'] as string)).limit(1);
    if (!doc) { res.status(404).json({ error: 'Document not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, doc.patientUsername);
    res.json(doc);
  } catch (err) { next(err); }
});

// POST /api/v1/records/documents
router.post('/documents', authenticate, validate(createDocumentSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername, title, category, mimeType, contentBase64, fileUrl, notes } = req.body;
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);

    const db = getDb();
    const [uploader] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);

    const [created] = await db
      .insert(patientDocuments)
      .values({
        patientUsername,
        title,
        category,
        mimeType,
        contentBase64: contentBase64 ?? null,
        fileUrl: fileUrl ?? null,
        notes: notes ?? null,
        uploadedByUserId: req.user!.userId,
        uploadedByName: uploader?.name ?? req.user!.email,
      })
      .returning();

    await recordClinicalEvent(
      patientUsername,
      'DOCUMENT_UPLOADED',
      { role: req.user!.role, id: req.user!.userId },
      { documentId: created!.id, title, category },
    );
    await recordAuditLog({ action: 'DOCUMENT_UPLOADED', resourceType: 'patient_document', resourceId: created!.id, req });
    const { contentBase64: _b64, ...safeMeta } = created!;
    res.status(201).json({ success: true, document: { ...safeMeta, hasInlineContent: Boolean(_b64) } });
  } catch (err) { next(err); }
});

// DELETE /api/v1/records/documents/:id
router.delete('/documents/:id', authenticate, validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [existing] = await db.select().from(patientDocuments).where(and(eq(patientDocuments.id, req.params['id'] as string))).limit(1);
    if (!existing) { res.status(404).json({ error: 'Document not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);

    await db.delete(patientDocuments).where(eq(patientDocuments.id, existing.id));
    await recordAuditLog({ action: 'DOCUMENT_DELETED', resourceType: 'patient_document', resourceId: existing.id, req });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// ─── Phase 20: Clinical Visit Summary / Doctor Sheet ──────────────────────────

// GET /api/v1/records/visit-summary?patientUsername=john
router.get('/visit-summary', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins cannot export individual patient clinical summaries.' });
      return;
    }
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const [patient] = await db
      .select({
        id: users.id,
        name: users.name,
        patientUsername: users.patientUsername,
        phone: users.phone,
        hospital: users.hospital,
        assignedDoctorName: users.assignedDoctorName,
        assignedDoctorEmail: users.assignedDoctorEmail,
        timezone: users.timezone,
        age: users.age,
        weightKg: users.weightKg,
        egfr: users.egfr,
      })
      .from(users)
      .where(and(eq(users.role, 'patient'), eq(users.patientUsername, target)))
      .limit(1);

    if (!patient) {
      res.status(404).json({ error: `Patient "${target}" not found.` });
      return;
    }

    const clock = getLocalClock(new Date(), patient.timezone);
    const today = clock.dateStr;
    const cutoff30d = shiftDateStr(today, -29);

    const [
      activeMeds,
      allergies,
      conditions,
      logs30d,
      recentCheckins,
      latestRiskRows,
      upcomingAppointments,
      recentNotes,
    ] = await Promise.all([
      db
        .select()
        .from(medications)
        .where(and(eq(medications.patientUsername, target), eq(medications.active, true)))
        .orderBy(asc(medications.name)),
      db
        .select()
        .from(patientAllergies)
        .where(eq(patientAllergies.patientId, patient.id))
        .orderBy(desc(patientAllergies.createdAt)),
      db
        .select()
        .from(patientDiseases)
        .where(eq(patientDiseases.patientId, patient.id))
        .orderBy(desc(patientDiseases.createdAt)),
      db
        .select({ status: adherenceLogs.status })
        .from(adherenceLogs)
        .where(and(
          eq(adherenceLogs.patientUsername, target),
          gte(adherenceLogs.date, cutoff30d),
          lte(adherenceLogs.date, today),
        )),
      db
        .select()
        .from(wellnessCheckins)
        .where(eq(wellnessCheckins.patientUsername, target))
        .orderBy(desc(wellnessCheckins.date))
        .limit(10),
      db
        .select()
        .from(riskAssessments)
        .where(eq(riskAssessments.patientUsername, target))
        .orderBy(desc(riskAssessments.evaluatedAt))
        .limit(1),
      db
        .select()
        .from(appointments)
        .where(and(eq(appointments.patientUsername, target), eq(appointments.status, 'scheduled')))
        .orderBy(asc(appointments.scheduledAt))
        .limit(10),
      db
        .select({
          id: clinicalNotes.id,
          category: clinicalNotes.category,
          note: clinicalNotes.note,
          authorName: clinicalNotes.doctorName,
          createdAt: clinicalNotes.createdAt,
        })
        .from(clinicalNotes)
        .where(eq(clinicalNotes.patientUsername, target))
        .orderBy(desc(clinicalNotes.createdAt))
        .limit(5),
    ]);

    const medIds = activeMeds.map((m) => m.id);
    const slotRows = medIds.length > 0
      ? await db.select().from(medicationTimeSlots).where(inArray(medicationTimeSlots.medicationId, medIds))
      : [];
    const slotsByMed = new Map<string, Array<{ slot: string; time: string }>>();
    for (const s of slotRows) {
      const list = slotsByMed.get(s.medicationId) ?? [];
      list.push({ slot: s.slot, time: s.time });
      slotsByMed.set(s.medicationId, list);
    }

    const taken30 = logs30d.filter((l) => l.status === 'taken').length;
    const missed30 = logs30d.filter((l) => l.status === 'missed').length;
    const skipped30 = logs30d.filter((l) => l.status === 'skipped').length;
    const adherencePct30d = taken30 + missed30 > 0 ? Math.round((taken30 / (taken30 + missed30)) * 100) : null;

    await recordAuditLog({ action: 'VISIT_SUMMARY_EXPORTED', resourceType: 'visit_summary', resourceId: patient.id, req });

    res.json({
      generatedAt: new Date().toISOString(),
      patient: {
        name: patient.name,
        patientUsername: patient.patientUsername,
        phone: patient.phone,
        hospital: patient.hospital,
        assignedDoctorName: patient.assignedDoctorName,
        age: patient.age,
        weightKg: patient.weightKg,
        egfr: patient.egfr,
      },
      adherence30d: {
        startDate: cutoff30d,
        endDate: today,
        taken: taken30,
        missed: missed30,
        skipped: skipped30,
        adherencePct: adherencePct30d,
      },
      activeMedications: activeMeds.map((m) => ({
        id: m.id,
        name: m.name,
        dosage: m.dosage,
        category: m.category,
        mealRelation: m.mealRelation,
        criticality: m.criticality,
        pillsRemaining: m.pillsRemaining,
        prescribedByDoctor: m.prescribedByDoctor,
        overrideReason: m.overrideReason,
        timeSlots: slotsByMed.get(m.id) ?? [],
      })),
      allergies: allergies.map((a) => ({
        allergen: a.allergen,
        reaction: a.reaction,
        severity: a.severity,
      })),
      conditions: conditions.map((d) => ({
        diseaseName: d.diseaseName,
        severity: d.severity,
        notes: d.notes,
        diagnosedByDoctor: d.diagnosedByDoctor,
      })),
      latestRisk: latestRiskRows[0] ?? null,
      recentVitals: recentCheckins.map((c) => ({
        date: c.date,
        mood: c.mood,
        painLevel: c.painLevel,
        symptoms: c.symptoms ?? [],
        bpSystolic: c.bpSystolic,
        bpDiastolic: c.bpDiastolic,
        bloodGlucose: c.bloodGlucose,
        spo2: c.spo2,
        heartRate: c.heartRate,
      })),
      upcomingAppointments,
      recentClinicalNotes: recentNotes,
    });
  } catch (err) { next(err); }
});

// ─── Phase 22: Emergency Medical ID ("ICE Card") ─────────────────────────────

const BLOOD_GROUPS = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-', 'Unknown'] as const;

const updateMedicalIdSchema = z.object({
  patientUsername: z.string().trim().min(1).toLowerCase().optional(),
  bloodGroup: z.enum(BLOOD_GROUPS).nullable().optional(),
  emergencyContactName: z.string().trim().max(120).nullable().optional(),
  emergencyContactPhone: z.string().trim().max(40).nullable().optional(),
  emergencyContactRelation: z.string().trim().max(60).nullable().optional(),
  medicalIdNotes: z.string().trim().max(500).nullable().optional(),
});

const HIGH_RISK_MED_RE = /warfarin|apixaban|rivaroxaban|dabigatran|clopidogrel|aspirin|insulin|metformin|digoxin|amiodarone|nitroglycerin|epinephrine/i;

// GET /api/v1/records/medical-id?patientUsername=john
router.get('/medical-id', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins do not have access to individual patient Medical IDs.' });
      return;
    }
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = (patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const [patient] = await db
      .select({
        id: users.id,
        name: users.name,
        patientUsername: users.patientUsername,
        phone: users.phone,
        hospital: users.hospital,
        assignedDoctorName: users.assignedDoctorName,
        assignedDoctorEmail: users.assignedDoctorEmail,
        age: users.age,
        weightKg: users.weightKg,
        egfr: users.egfr,
        bloodGroup: users.bloodGroup,
        emergencyContactName: users.emergencyContactName,
        emergencyContactPhone: users.emergencyContactPhone,
        emergencyContactRelation: users.emergencyContactRelation,
        medicalIdNotes: users.medicalIdNotes,
      })
      .from(users)
      .where(and(eq(users.role, 'patient'), eq(users.patientUsername, target)))
      .limit(1);

    if (!patient) {
      res.status(404).json({ error: `Patient "${target}" not found.` });
      return;
    }

    const [activeMeds, allergies, conditions] = await Promise.all([
      db
        .select()
        .from(medications)
        .where(and(eq(medications.patientUsername, target), eq(medications.active, true)))
        .orderBy(asc(medications.name)),
      db
        .select()
        .from(patientAllergies)
        .where(eq(patientAllergies.patientId, patient.id))
        .orderBy(desc(patientAllergies.createdAt)),
      db
        .select()
        .from(patientDiseases)
        .where(eq(patientDiseases.patientId, patient.id))
        .orderBy(desc(patientDiseases.createdAt)),
    ]);

    const criticalMedications = activeMeds
      .filter(
        (m) =>
          m.criticality === 'critical' ||
          m.criticality === 'high' ||
          HIGH_RISK_MED_RE.test(`${m.name} ${m.category ?? ''}`),
      )
      .map((m) => ({
        id: m.id,
        name: m.name,
        dosage: m.dosage,
        criticality: m.criticality,
        category: m.category,
      }));

    res.json({
      patient: {
        name: patient.name,
        patientUsername: patient.patientUsername,
        phone: patient.phone,
        hospital: patient.hospital,
        assignedDoctorName: patient.assignedDoctorName,
        age: patient.age,
        weightKg: patient.weightKg,
        egfr: patient.egfr,
        bloodGroup: patient.bloodGroup,
        emergencyContactName: patient.emergencyContactName,
        emergencyContactPhone: patient.emergencyContactPhone,
        emergencyContactRelation: patient.emergencyContactRelation,
        medicalIdNotes: patient.medicalIdNotes,
      },
      allergies: allergies.map((a) => ({
        id: a.id,
        allergen: a.allergen,
        reaction: a.reaction,
        severity: a.severity,
      })),
      conditions: conditions.map((d) => ({
        id: d.id,
        diseaseName: d.diseaseName,
        severity: d.severity,
      })),
      criticalMedications,
      activeMedicationsCount: activeMeds.length,
    });
  } catch (err) { next(err); }
});

// PATCH /api/v1/records/medical-id
router.patch('/medical-id', authenticate, validate(updateMedicalIdSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins cannot modify individual patient Medical IDs.' });
      return;
    }
    const body = req.body as z.infer<typeof updateMedicalIdSchema>;
    const target = (body.patientUsername || req.user!.patientUsername || '').trim().toLowerCase();
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const db = getDb();
    const [patient] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.role, 'patient'), eq(users.patientUsername, target)))
      .limit(1);
    if (!patient) {
      res.status(404).json({ error: `Patient "${target}" not found.` });
      return;
    }

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (body.bloodGroup !== undefined) patch.bloodGroup = body.bloodGroup;
    if (body.emergencyContactName !== undefined) patch.emergencyContactName = body.emergencyContactName || null;
    if (body.emergencyContactPhone !== undefined) patch.emergencyContactPhone = body.emergencyContactPhone || null;
    if (body.emergencyContactRelation !== undefined) patch.emergencyContactRelation = body.emergencyContactRelation || null;
    if (body.medicalIdNotes !== undefined) patch.medicalIdNotes = body.medicalIdNotes || null;

    const [updated] = await db
      .update(users)
      .set(patch)
      .where(eq(users.id, patient.id))
      .returning({
        bloodGroup: users.bloodGroup,
        emergencyContactName: users.emergencyContactName,
        emergencyContactPhone: users.emergencyContactPhone,
        emergencyContactRelation: users.emergencyContactRelation,
        medicalIdNotes: users.medicalIdNotes,
      });

    await recordAuditLog({ action: 'MEDICAL_ID_UPDATED', resourceType: 'medical_id', resourceId: patient.id, req });
    res.json({ success: true, medicalId: updated });
  } catch (err) { next(err); }
});

export default router;
