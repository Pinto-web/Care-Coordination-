import type { Request } from 'express';
import { eq } from 'drizzle-orm';
import { getDb } from '../db';
import { clientActions } from '../db/schema';

/**
 * Offline-queue idempotency. The mobile queue sends `X-Client-Uuid` with every retried action.
 * Returns true the first time a UUID is seen, false for duplicates (caller should return 200 and skip work).
 */
export async function claimClientAction(req: Request, actionType: string): Promise<boolean> {
  const uuid = req.header('x-client-uuid');
  if (!uuid) return true; // legacy / online-only callers
  const db = getDb();
  const inserted = await db
    .insert(clientActions)
    .values({ clientUuid: uuid, actionType, userId: req.user?.userId })
    .onConflictDoNothing()
    .returning({ id: clientActions.clientUuid });
  return inserted.length > 0;
}

/**
 * Roll back a newly claimed `X-Client-Uuid` when the downstream write throws,
 * so a transient failure or validation error never permanently burns the client's retry token.
 */
export async function releaseClientAction(req: Request): Promise<void> {
  const uuid = req.header('x-client-uuid');
  if (!uuid) return;
  try {
    const db = getDb();
    await db.delete(clientActions).where(eq(clientActions.clientUuid, uuid));
  } catch {
    // best-effort rollback
  }
}
