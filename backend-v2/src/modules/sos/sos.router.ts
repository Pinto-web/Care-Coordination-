import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/auth';
import { validateUuidParam } from '../../middleware/validateUuid';
import { recordAuditLog } from '../../shared/audit';
import { sosService } from './sos.service';

const router = Router();

const triggerSchema = z.object({
  clientUuid: z.string().min(8).max(100),
  deviceTimestamp: z.string().max(40).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

// POST /api/v1/sos            (patient) — idempotent on clientUuid
router.post('/', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const input = triggerSchema.parse(req.body);
    const result = await sosService.trigger(req.user!, input);
    if (!result.duplicate) {
      await recordAuditLog({ action: 'SOS_TRIGGERED', resourceType: 'caregiver_alert', resourceId: result.alert.id, req });
    }
    res.status(result.duplicate ? 200 : 201).json({ success: true, ...result });
  } catch (err) { next(err); }
});

// GET /api/v1/sos/active      open SOS visible to the caller
router.get('/active', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try { res.json(await sosService.active(req.user!)); } catch (err) { next(err); }
});

// POST /api/v1/sos/:id/acknowledge   (caregiver | doctor)
router.post('/:id/acknowledge', authenticate, validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ success: true, alert: await sosService.acknowledge(req.user!, req.params['id'] as string) }); } catch (err) { next(err); }
});

// POST /api/v1/sos/:id/resolve       (caregiver | doctor) — never automatic
router.post('/:id/resolve', authenticate, validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { note } = z.object({ note: z.string().max(500).optional() }).parse(req.body ?? {});
    const alert = await sosService.resolve(req.user!, req.params['id'] as string, note);
    await recordAuditLog({ action: 'SOS_RESOLVED', resourceType: 'caregiver_alert', resourceId: alert.id, req });
    res.json({ success: true, alert });
  } catch (err) { next(err); }
});

export default router;
