import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db';
import { users } from '../../db/schema';
import { authenticate, authorize } from '../../middleware/auth';
import { notificationsService } from './notifications.service';
import { digestService } from './digest.service';

const router = Router();

const preferencesSchema = z.object({
  quietHoursEnabled: z.boolean().optional(),
  quietHoursStart: z.number().int().min(0).max(23).optional(),
  quietHoursEnd: z.number().int().min(0).max(23).optional(),
  digestIntervalMinutes: z.number().int().min(15).max(240).optional(),
});

// GET /api/v1/notifications/preferences — per-user quiet hours & digest cadence (HIGH/CRITICAL/SOS always bypass)
router.get('/preferences', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [row] = await db
      .select({
        quietHoursEnabled: users.quietHoursEnabled,
        quietHoursStart: users.quietHoursStart,
        quietHoursEnd: users.quietHoursEnd,
        digestIntervalMinutes: users.digestIntervalMinutes,
        timezone: users.timezone,
      })
      .from(users)
      .where(eq(users.id, req.user!.userId))
      .limit(1);
    if (!row) { res.status(404).json({ error: 'User not found.' }); return; }
    res.json({
      ...row,
      safetyNotice: 'HIGH, CRITICAL, and SOS emergency alerts always bypass quiet hours and digest batching.',
    });
  } catch (err) { next(err); }
});

// PATCH /api/v1/notifications/preferences
router.patch('/preferences', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const parsed = preferencesSchema.parse(req.body ?? {});
    const db = getDb();
    const [updated] = await db
      .update(users)
      .set({
        ...(parsed.quietHoursEnabled !== undefined ? { quietHoursEnabled: parsed.quietHoursEnabled } : {}),
        ...(parsed.quietHoursStart !== undefined ? { quietHoursStart: parsed.quietHoursStart } : {}),
        ...(parsed.quietHoursEnd !== undefined ? { quietHoursEnd: parsed.quietHoursEnd } : {}),
        ...(parsed.digestIntervalMinutes !== undefined ? { digestIntervalMinutes: parsed.digestIntervalMinutes } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, req.user!.userId))
      .returning({
        quietHoursEnabled: users.quietHoursEnabled,
        quietHoursStart: users.quietHoursStart,
        quietHoursEnd: users.quietHoursEnd,
        digestIntervalMinutes: users.digestIntervalMinutes,
        timezone: users.timezone,
      });
    if (!updated) { res.status(404).json({ error: 'User not found.' }); return; }
    res.json({
      success: true,
      ...updated,
      safetyNotice: 'HIGH, CRITICAL, and SOS emergency alerts always bypass quiet hours and digest batching.',
    });
  } catch (err) { next(err); }
});

// POST /api/v1/notifications/token
router.post('/token', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { expoToken, platform } = z
      .object({ expoToken: z.string().min(10).max(200), platform: z.string().optional() })
      .parse(req.body);
    res.json(await notificationsService.registerToken(req.user!.userId, expoToken, platform));
  } catch (err) { next(err); }
});

// DELETE /api/v1/notifications/token
router.delete('/token', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { expoToken } = z.object({ expoToken: z.string().min(10).max(200).optional() }).parse(req.body ?? {});
    res.json(await notificationsService.unregisterToken(req.user!.userId, expoToken));
  } catch (err) { next(err); }
});

// POST /api/v1/notifications/digest/flush (force-flush pending GROUP/DEFER digests — global admin operation)
router.post('/digest/flush', authenticate, authorize('hospital_admin'), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await digestService.flushPendingDigests(new Date(), { force: true });
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

export default router;
