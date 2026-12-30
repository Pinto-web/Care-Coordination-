import { Router, Request, Response, NextFunction } from 'express';
import { env } from '../../config/env';
import { riskService } from './risk.service';
import { careCircleService } from '../care-circle/care-circle.service';
import { authenticate } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { simulateMissedSchema } from '../../shared/schemas/wellness.schema';
import { isValidDateStr } from '../../shared/timezone';

const router = Router();

// GET /api/v1/risk?patientUsername=john
router.get('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { patientUsername, date } = req.query as { patientUsername?: string; date?: string };
    if (date !== undefined && !isValidDateStr(date)) {
      res.status(400).json({ error: 'Invalid date parameter. Expected YYYY-MM-DD.' });
      return;
    }
    const target = patientUsername || req.user!.patientUsername || '';
    await careCircleService.assertCanAccessPatient(req.user!, target);
    const result = await riskService.assess(target, date?.trim());
    res.json(result);
  } catch (err) { next(err); }
});

// GET /api/v1/risk/trends?patientUsername=john&days=14
router.get('/trends', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins do not have access to individual patient clinical vitals trends.' });
      return;
    }
    const { patientUsername, days } = req.query as { patientUsername?: string; days?: string };
    const target = patientUsername || req.user!.patientUsername || '';
    await careCircleService.assertCanAccessPatient(req.user!, target);
    const parsedDays = days !== undefined ? Number(days) : 14;
    const result = await riskService.getTrends(target, Number.isFinite(parsedDays) ? parsedDays : 14);
    res.json(result);
  } catch (err) { next(err); }
});

// GET /api/v1/risk/forecast?patientUsername=john — Phase 21 proactive refill run-out & 48h adherence risk
router.get('/forecast', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.user!.role === 'hospital_admin') {
      res.status(403).json({ error: 'Hospital admins do not have access to individual patient clinical forecasts.' });
      return;
    }
    const { patientUsername } = req.query as { patientUsername?: string };
    const target = patientUsername || req.user!.patientUsername || '';
    await careCircleService.assertCanAccessPatient(req.user!, target);
    const result = await riskService.getForecast(target);
    res.json(result);
  } catch (err) { next(err); }
});

// POST /api/v1/risk/simulate-missed-event (dev/test only — disabled in production)
router.post('/simulate-missed-event', authenticate, validate(simulateMissedSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (env.NODE_ENV === 'production') {
      res.status(403).json({ error: 'Simulation endpoints are disabled in production.' });
      return;
    }
    await careCircleService.assertCanAccessPatient(req.user!, req.body.patientUsername);
    const result = await riskService.simulateMissedEvent(req.body.patientUsername, req.body.date);
    res.json(result);
  } catch (err) { next(err); }
});

export default router;
