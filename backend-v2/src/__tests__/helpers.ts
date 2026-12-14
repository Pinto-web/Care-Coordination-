/**
 * Integration test helper: in-memory test database setup.
 * Uses a real PostgreSQL database (TEST_DATABASE_URL) or skips if unavailable.
 *
 * Run with: DATABASE_URL=<test_db_url> npm test
 */

import { getDb, closeDb } from '../db';

export async function setupTestDb() {
  // This will use the DATABASE_URL from .env
  // In CI, set DATABASE_URL to a dedicated test PostgreSQL instance
  const db = getDb();
  return db;
}

export async function teardownTestDb() {
  await closeDb();
}

/**
 * Generate a unique test email to avoid conflicts between test runs.
 */
export function uniqueEmail(prefix = 'test') {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2)}@testmedcare.dev`;
}

export const testPatientUsername = `testpatient_${Date.now()}`;

/**
 * Remove users created by previous test runs (all use @testmedcare.dev) so fixed-name
 * fixtures such as 'Test Patient' (unique patient_username) don't collide between runs.
 */
export async function cleanupTestUsers() {
  const { sql } = await import('drizzle-orm');
  const { users } = await import('../db/schema');
  await getDb().delete(users).where(sql`${users.email} like '%@testmedcare.dev'`);
}
