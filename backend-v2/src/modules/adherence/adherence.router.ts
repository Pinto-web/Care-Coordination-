import { Router, Request, Response, NextFunction } from 'express';
import { adherenceService } from './adherence.service';
import { adherenceRepository } from './adherence.repository';
import { coordinator } from '../coordinator/coordinator.service';
import { careCircleService } from '../care-circle/care-circle.service';
import { authenticate, authorize } from '../../middleware/auth';
import { validateUuidParam } from '../../middleware/validateUuid';

const router = Router();

// GET /api/v1/adherence?patientUsername=john
router.get('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = patientUsername || req.user!.patientUsername || '';
    await careCircleService.assertCanAccessPatient(req.user!, target);
    const data = await adherenceService.getAdherence(target);
    res.json(data);
  } catch (err) { next(err); }
});

// POST /api/v1/adherence/mark-missed/:id
router.post('/mark-missed/:id', authenticate, authorize('caregiver', 'doctor', 'hospital_admin'), validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await adherenceRepository.findById(req.params['id'] as string);
    if (!existing) { res.status(404).json({ error: 'Adherence log not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, existing.patientUsername);
    if (existing.status === 'taken') { res.status(400).json({ error: 'Cannot mark an already taken dose as missed.' }); return; }
    const log = await adherenceRepository.markMissed(existing.id);
    if (!log) { res.status(404).json({ error: 'Adherence log not found.' }); return; }
    await coordinator.handleEvent(log.patientUsername, 'DOSE_MISSED', { role: req.user!.role, id: req.user!.userId });
    res.json(log);
  } catch (err) { next(err); }
});

export default router;
