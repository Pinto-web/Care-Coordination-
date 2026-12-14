import type { Request } from 'express';
import { getDb } from '../db';
import { auditLogs } from '../db/schema';

export interface AuditEntry {
  actorId?: string | null;
  action: string;
  resourceType?: string;
  resourceId?: string | null;
  req?: Request;
  ipAddress?: string | null;
}

/**
 * Append a security/clinical audit record to `audit_logs`.
 * Best-effort: never fails the primary request if audit logging hits a transient DB error.
 */
export async function recordAuditLog(entry: AuditEntry): Promise<void> {
  try {
    const db = getDb();
    const ipAddress =
      entry.ipAddress ??
      entry.req?.ip ??
      (typeof entry.req?.headers['x-forwarded-for'] === 'string'
        ? entry.req.headers['x-forwarded-for'].split(',')[0]?.trim()
        : undefined) ??
      null;

    await db.insert(auditLogs).values({
      actorId: entry.actorId ?? entry.req?.user?.userId ?? null,
      action: entry.action,
      resourceType: entry.resourceType ?? null,
      resourceId: entry.resourceId ?? null,
      ipAddress,
    });
  } catch (err) {
    console.error('⚠️  Audit log write failed:', (err as Error).message);
  }
}
