import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db';
import { appointments, patientDocuments, users } from '../../db/schema';
import { authenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { validateUuidParam } from '../../middleware/validateUuid';
import { careCircleService } from '../care-circle/care-circle.service';
import { recordClinicalEvent } from '../coordinator/coordinator.service';
import { recordAuditLog } from '../../shared/audit';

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

export default router;
