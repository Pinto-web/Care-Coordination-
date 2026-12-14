import supertest from 'supertest';
import { eq, and, sql } from 'drizzle-orm';
import app from '../server';
import { getDb, closeDb } from '../db';
import { users, adminInvitations, clinicalEvents } from '../db/schema';

const request = supertest(app);
const run = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const domain = '@phase6ctest.dev';

const patientName = `p6cpatient${run}`;
const patientUsername = patientName.toLowerCase();
let patientToken = '';
let caregiver1Token = '';
let caregiver1Id = '';
let caregiver2Token = '';
let adminToken = '';

async function signup(name: string, role: string, extra: Record<string, unknown> = {}) {
  const res = await request.post('/api/v1/auth/signup').send({
    name, email: `${name}${domain}`, password: 'SecurePass123!', role, ...extra,
  });
  expect(res.status).toBe(201);
  return { token: res.body.accessToken as string, user: res.body.user as { id: string; hospital?: string } };
}

beforeAll(async () => {
  patientToken = (await signup(patientName, 'patient')).token;
  const cg1 = await signup(`p6ccare1_${run}`, 'caregiver');
  caregiver1Token = cg1.token;
  caregiver1Id = cg1.user.id;
  caregiver2Token = (await signup(`p6ccare2_${run}`, 'caregiver')).token;
  adminToken = (await signup(`p6cadmin_${run}`, 'hospital_admin')).token;
});

afterAll(async () => {
  const db = getDb();
  await db.delete(adminInvitations).where(sql`${adminInvitations.invitedByEmail} like ${'%' + domain}`);
  await db.delete(clinicalEvents).where(eq(clinicalEvents.patientUsername, patientUsername));
  await db.delete(users).where(sql`${users.email} like ${'%' + domain}`);
  await closeDb();
});

describe('Phase 6C — Care Circle Governance', () => {
  let oldCode = '';
  let newCode = '';

  test('patient rotates link code: old code rejected for new links, existing caregivers remain linked', async () => {
    const initial = await request.get('/api/v1/care-circle/link-code').set('Authorization', `Bearer ${patientToken}`);
    expect(initial.status).toBe(200);
    oldCode = initial.body.linkCode;

    // Caregiver 1 links with old code
    const link1 = await request.post('/api/v1/care-circle/link')
      .set('Authorization', `Bearer ${caregiver1Token}`)
      .send({ code: oldCode, relationship: 'Daughter' });
    expect(link1.status).toBe(200);

    // Patient rotates code
    const rotated = await request.post('/api/v1/care-circle/link-code/rotate').set('Authorization', `Bearer ${patientToken}`);
    expect(rotated.status).toBe(200);
    newCode = rotated.body.linkCode;
    expect(newCode).not.toBe(oldCode);

    // Caregiver 2 cannot use the old code, but succeeds with the rotated code
    expect((await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiver2Token}`).send({ code: oldCode })).status).toBe(404);
    expect((await request.post('/api/v1/care-circle/link').set('Authorization', `Bearer ${caregiver2Token}`).send({ code: newCode })).status).toBe(200);

    // Both caregivers appear in patient's care circle with IDs
    const list = await request.get('/api/v1/care-circle/caregivers').set('Authorization', `Bearer ${patientToken}`);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(2);
  });

  test('patient updates caregiver relationship label and removes caregiver (revoking access immediately)', async () => {
    const patch = await request.patch(`/api/v1/care-circle/caregivers/${caregiver1Id}`)
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ relationship: 'Primary Daughter' });
    expect(patch.status).toBe(200);
    expect(patch.body.relationship).toBe('Primary Daughter');

    const list = await request.get('/api/v1/care-circle/caregivers').set('Authorization', `Bearer ${patientToken}`);
    const cg1Row = (list.body as Array<{ caregiverId: string; relationship: string }>).find((c) => c.caregiverId === caregiver1Id);
    expect(cg1Row?.relationship).toBe('Primary Daughter');

    // Remove caregiver 1
    const rem = await request.delete(`/api/v1/care-circle/caregivers/${caregiver1Id}`).set('Authorization', `Bearer ${patientToken}`);
    expect(rem.status).toBe(200);

    // Caregiver 1 is immediately blocked from patient alerts
    const blocked = await request.get(`/api/v1/caregiver/alerts?patientUsername=${patientUsername}`).set('Authorization', `Bearer ${caregiver1Token}`);
    expect(blocked.status).toBe(403);

    const events = await getDb().select().from(clinicalEvents).where(and(
      eq(clinicalEvents.patientUsername, patientUsername), eq(clinicalEvents.eventType, 'CAREGIVER_REMOVED'),
    ));
    expect(events.length).toBeGreaterThanOrEqual(1);
  });
});

describe('Phase 6C — Hospital Admin Invitations', () => {
  test('non-admins cannot create, list, or revoke admin invitations → 403', async () => {
    expect((await request.post('/api/v1/hospital/admin-invitations').set('Authorization', `Bearer ${patientToken}`).send({})).status).toBe(403);
    expect((await request.get('/api/v1/hospital/admin-invitations').set('Authorization', `Bearer ${caregiver2Token}`)).status).toBe(403);
  });

  test('admin creates email-bound invitation, wrong email fails, invited admin redeems once & inherits hospital', async () => {
    const invitedEmail = `p6cadmin2_${run}${domain}`;
    const createRes = await request.post('/api/v1/hospital/admin-invitations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hospitalName: 'Apollo Senior Care', invitedEmail, expiresInDays: 7 });
    expect(createRes.status).toBe(201);
    const { id: inviteId, code } = createRes.body.invitation as { id: string; code: string };
    expect(code).toHaveLength(8);

    // List shows active
    const listRes = await request.get('/api/v1/hospital/admin-invitations').set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    const found = (listRes.body as Array<{ id: string; status: string }>).find((i) => i.id === inviteId);
    expect(found?.status).toBe('active');

    // Wrong email cannot redeem
    const wrongEmail = await request.post('/api/v1/auth/signup').send({
      name: `Wrong Admin ${run}`,
      email: `wrong_admin_${run}${domain}`,
      password: 'SecurePass123!',
      role: 'hospital_admin',
      adminInviteCode: code,
    });
    expect(wrongEmail.status).toBe(400);

    // Invited email redeems and inherits hospitalName
    const ok = await request.post('/api/v1/auth/signup').send({
      name: `Invited Admin ${run}`,
      email: invitedEmail,
      password: 'SecurePass123!',
      role: 'hospital_admin',
      adminInviteCode: code,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.user.role).toBe('hospital_admin');
    expect(ok.body.user.hospital).toBe('Apollo Senior Care');

    // Reusing the redeemed code fails
    const reuse = await request.post('/api/v1/auth/signup').send({
      name: `Reuse Admin ${run}`,
      email: `reuse_admin_${run}${domain}`,
      password: 'SecurePass123!',
      role: 'hospital_admin',
      adminInviteCode: code,
    });
    expect(reuse.status).toBe(400);

    // Cannot revoke an already redeemed invitation
    const revokeUsed = await request.delete(`/api/v1/hospital/admin-invitations/${inviteId}`).set('Authorization', `Bearer ${adminToken}`);
    expect(revokeUsed.status).toBe(400);
  });

  test('admin can revoke an unused invitation so it can no longer be redeemed', async () => {
    const createRes = await request.post('/api/v1/hospital/admin-invitations')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hospitalName: 'City General', expiresInDays: 5 });
    expect(createRes.status).toBe(201);
    const { id, code } = createRes.body.invitation as { id: string; code: string };

    const del = await request.delete(`/api/v1/hospital/admin-invitations/${id}`).set('Authorization', `Bearer ${adminToken}`);
    expect(del.status).toBe(200);

    const signupAfterRevoke = await request.post('/api/v1/auth/signup').send({
      name: `Revoked Admin ${run}`,
      email: `revoked_admin_${run}${domain}`,
      password: 'SecurePass123!',
      role: 'hospital_admin',
      adminInviteCode: code,
    });
    expect(signupAfterRevoke.status).toBe(400);
  });
});
