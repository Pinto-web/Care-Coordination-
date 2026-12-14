import { Router, Request, Response, NextFunction } from 'express';
import { wellnessService } from './wellness.service';
import { claimClientAction, releaseClientAction } from '../../shared/clientAction';
import { coordinator } from '../coordinator/coordinator.service';
import { careCircleService } from '../care-circle/care-circle.service';
import { authenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { wellnessCheckinSchema } from '../../shared/schemas/wellness.schema';
import { isValidDateStr } from '../../shared/timezone';

const router = Router();

// GET /api/v1/wellness?patientUsername=john
router.get('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername, date } = req.query as { patientUsername?: string; date?: string };
    if (date !== undefined && !isValidDateStr(date)) {
      res.status(400).json({ error: 'Invalid date parameter. Expected YYYY-MM-DD.' });
      return;
    }
    const target = patientUsername || req.user!.patientUsername || '';
    await careCircleService.assertCanAccessPatient(req.user!, target);
    const data = await wellnessService.getWellness(target, date?.trim());
    res.json(data);
  } catch (err) { next(err); }
});

// POST /api/v1/wellness
router.post('/', authenticate, validate(wellnessCheckinSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    await careCircleService.assertCanAccessPatient(req.user!, req.body.patientUsername);
    if (!(await claimClientAction(req, 'checkin'))) { res.json({ success: true, duplicate: true }); return; }
    let result;
    try {
      result = await wellnessService.submitWellness(req.body);
    } catch (writeErr) {
      await releaseClientAction(req);
      throw writeErr;
    }
    await coordinator.handleEvent(req.body.patientUsername, 'CHECKIN_SUBMITTED', { role: req.user!.role, id: req.user!.userId });
    res.status(201).json(result);
  } catch (err) { next(err); }
});

// DELETE /api/v1/wellness?patientUsername=john
router.delete('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername, date } = req.query as { patientUsername?: string; date?: string };
    if (!patientUsername?.trim()) { res.status(400).json({ error: 'patientUsername is required.' }); return; }
    if (date !== undefined && !isValidDateStr(date)) {
      res.status(400).json({ error: 'Invalid date parameter. Expected YYYY-MM-DD.' });
      return;
    }
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);
    const result = await wellnessService.resetWellness(patientUsername, date?.trim());
    // Re-evaluate risk & reconcile open concerns without emitting CHECKIN_MISSED (which would suppress post-noon scheduler alerts)
    await coordinator.handleEvent(
      patientUsername,
      'CHECKIN_RESET',
      { role: req.user!.role, id: req.user!.userId },
      { reason: 'wellness_reset', date: date?.trim() ?? null },
    );
    res.json(result);
  } catch (err) { next(err); }
});

export default router;
