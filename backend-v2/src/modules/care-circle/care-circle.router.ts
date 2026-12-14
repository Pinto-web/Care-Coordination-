import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth';
import { recordAuditLog } from '../../shared/audit';
import { careCircleService } from './care-circle.service';

const router = Router();

// GET /api/v1/care-circle/link-code   (patient)
router.get('/link-code', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const linkCode = await careCircleService.getOrCreateLinkCode(req.user!.userId);
    res.json({ linkCode });
  } catch (err) { next(err); }
});

// POST /api/v1/care-circle/link-code/rotate   (patient) — invalidate old code & issue a new one
router.post('/link-code/rotate', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const linkCode = await careCircleService.rotateLinkCode(req.user!.userId);
    await recordAuditLog({ action: 'LINK_CODE_ROTATED', resourceType: 'user', resourceId: req.user!.userId, req });
    res.json({ success: true, linkCode });
  } catch (err) { next(err); }
});

// GET /api/v1/care-circle/caregivers   (patient) — who is linked to me
router.get('/caregivers', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'patient') { res.status(403).json({ error: 'Patients only.' }); return; }
    res.json(await careCircleService.caregiversForPatient(req.user!.userId));
  } catch (err) { next(err); }
});

// DELETE /api/v1/care-circle/caregivers/:caregiverId   (patient) — remove a linked caregiver
router.delete('/caregivers/:caregiverId', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'patient') { res.status(403).json({ error: 'Patients only.' }); return; }
    const caregiverId = z.string().uuid('Invalid caregiver ID').parse(req.params['caregiverId']);
    const result = await careCircleService.removeCaregiverByPatient(req.user!.userId, caregiverId);
    await recordAuditLog({ action: 'CAREGIVER_REMOVED', resourceType: 'care_link', resourceId: caregiverId, req });
    res.json(result);
  } catch (err) { next(err); }
});

// PATCH /api/v1/care-circle/caregivers/:caregiverId   (patient) — update relationship label
router.patch('/caregivers/:caregiverId', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'patient') { res.status(403).json({ error: 'Patients only.' }); return; }
    const caregiverId = z.string().uuid('Invalid caregiver ID').parse(req.params['caregiverId']);
    const { relationship } = z.object({ relationship: z.string().trim().min(1).max(60) }).parse(req.body);
    res.json(await careCircleService.updateCaregiverRelationship(req.user!.userId, caregiverId, relationship));
  } catch (err) { next(err); }
});

// POST /api/v1/care-circle/link {code, relationship?}   (caregiver)
router.post('/link', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'caregiver') { res.status(403).json({ error: 'Caregivers only.' }); return; }
    const { code, relationship } = z
      .object({ code: z.string().min(4).max(12), relationship: z.string().trim().max(60).optional() })
      .parse(req.body);
    res.json(await careCircleService.linkCaregiver(req.user!.userId, code, relationship));
  } catch (err) { next(err); }
});

// DELETE /api/v1/care-circle/link/:patientUsername   (caregiver)
router.delete('/link/:patientUsername', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'caregiver') { res.status(403).json({ error: 'Caregivers only.' }); return; }
    res.json(await careCircleService.unlinkCaregiver(req.user!.userId, req.params['patientUsername'] as string));
  } catch (err) { next(err); }
});

// GET /api/v1/care-circle/patients   (caregiver)
router.get('/patients', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role !== 'caregiver') { res.status(403).json({ error: 'Caregivers only.' }); return; }
    res.json(await careCircleService.patientsForCaregiver(req.user!.userId));
  } catch (err) { next(err); }
});

export default router;
