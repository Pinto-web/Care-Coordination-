import supertest from 'supertest';
import app from '../server';
import { closeDb } from '../db';
import { uniqueEmail, testPatientUsername, cleanupTestUsers } from './helpers';

const request = supertest(app);

// Store tokens between tests
let patientAccessToken = '';
let caregiverAccessToken = '';
let doctorAccessToken = '';
let adminAccessToken = '';
let patientEmail = '';
let doctorCodeForTest = '';

beforeAll(async () => {
  await cleanupTestUsers();
});

afterAll(async () => {
  await cleanupTestUsers();
  await closeDb();
});

describe('Health Check', () => {
  test('GET /health → 200 with status=healthy', async () => {
    const res = await request.get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('healthy');
    expect(res.body.service).toBe('MedCare API v2');
  });
});

describe('Auth — Signup', () => {
  test('POST /api/v1/auth/signup — Patient signup', async () => {
    patientEmail = uniqueEmail('patient');
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Test Patient',
      email: patientEmail,
      password: 'SecurePass123!',
      role: 'patient',
    });
    expect(res.status).toBe(201);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.user.role).toBe('patient');
    expect(res.body.user.patientUsername).toBe('test patient');
    patientAccessToken = res.body.accessToken;
  });

  test('POST /api/v1/auth/signup — Caregiver signup', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Test Caregiver',
      email: uniqueEmail('caregiver'),
      password: 'SecurePass123!',
      role: 'caregiver',
      relationshipToElderly: 'Daughter',
    });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('caregiver');
    caregiverAccessToken = res.body.accessToken;
  });

  test('POST /api/v1/auth/signup — Hospital Admin signup', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Hospital Admin Test',
      email: uniqueEmail('admin'),
      password: 'SecurePass123!',
      role: 'hospital_admin',
    });
    expect(res.status).toBe(201);
    adminAccessToken = res.body.accessToken;
  });

  test('POST /api/v1/auth/signup — Duplicate email → 400', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Duplicate',
      email: patientEmail,
      password: 'SecurePass123!',
      role: 'patient',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('already exists');
  });

  test('POST /api/v1/auth/signup — Doctor without code → 400', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Dr. No Code',
      email: uniqueEmail('doctor'),
      password: 'SecurePass123!',
      role: 'doctor',
    });
    expect(res.status).toBe(400);
  });

  test('POST /api/v1/auth/signup — Invalid email → 400', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Invalid',
      email: 'not-an-email',
      password: 'SecurePass123!',
      role: 'patient',
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });

  test('POST /api/v1/auth/signup — Short password → 400', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Short',
      email: uniqueEmail('short'),
      password: 'abc',
      role: 'patient',
    });
    expect(res.status).toBe(400);
  });
});

describe('Auth — Login', () => {
  test('POST /api/v1/auth/login — Valid credentials → tokens', async () => {
    const res = await request.post('/api/v1/auth/login').send({
      email: patientEmail,
      password: 'SecurePass123!',
    });
    expect(res.status).toBe(200);
    expect(res.body.accessToken).toBeDefined();
    expect(res.body.refreshToken).toBeDefined();
    expect(res.body.user.email).toBe(patientEmail);
    patientAccessToken = res.body.accessToken;
  });

  test('POST /api/v1/auth/login — Wrong password → 401', async () => {
    const res = await request.post('/api/v1/auth/login').send({
      email: patientEmail,
      password: 'WrongPassword!',
    });
    expect(res.status).toBe(401);
  });

  test('POST /api/v1/auth/login — Unknown email → 401', async () => {
    const res = await request.post('/api/v1/auth/login').send({
      email: 'nobody@example.com',
      password: 'AnyPass123!',
    });
    expect(res.status).toBe(401);
  });
});

describe('Auth — Protected Routes', () => {
  test('GET /api/v1/auth/me — with token → user profile', async () => {
    const res = await request.get('/api/v1/auth/me').set('Authorization', `Bearer ${patientAccessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.email).toBe(patientEmail);
    expect(res.body.passwordHash).toBeUndefined(); // never expose hash
  });

  test('GET /api/v1/auth/me — no token → 401', async () => {
    const res = await request.get('/api/v1/auth/me');
    expect(res.status).toBe(401);
  });

  test('GET /api/v1/auth/me — invalid token → 401', async () => {
    const res = await request.get('/api/v1/auth/me').set('Authorization', 'Bearer INVALID_TOKEN');
    expect(res.status).toBe(401);
  });
});

describe('Hospital Admin — Generate Doctor Code', () => {
  test('POST /api/v1/hospital/generate-code → doctor code created', async () => {
    const res = await request
      .post('/api/v1/hospital/generate-code')
      .set('Authorization', `Bearer ${adminAccessToken}`)
      .send({ hospitalName: 'Test Hospital', specialization: 'Geriatrics' });
    expect(res.status).toBe(201);
    expect(res.body.doctorCode.code).toHaveLength(6);
    doctorCodeForTest = res.body.doctorCode.code;
  });

  test('POST /api/v1/hospital/generate-code — without admin token → 403', async () => {
    const res = await request
      .post('/api/v1/hospital/generate-code')
      .set('Authorization', `Bearer ${caregiverAccessToken}`)
      .send({ hospitalName: 'Test Hospital' });
    expect(res.status).toBe(403);
  });
});

describe('Auth — Doctor Signup with Code', () => {
  test('POST /api/v1/auth/signup — Doctor with valid code → 201', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Dr. Test Doctor',
      email: uniqueEmail('dr'),
      password: 'SecurePass123!',
      role: 'doctor',
      doctorCode: doctorCodeForTest,
      specialization: 'Geriatrics',
    });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('doctor');
    doctorAccessToken = res.body.accessToken;
  });

  test('POST /api/v1/auth/signup — same code twice → 400', async () => {
    const res = await request.post('/api/v1/auth/signup').send({
      name: 'Dr. Duplicate',
      email: uniqueEmail('dr2'),
      password: 'SecurePass123!',
      role: 'doctor',
      doctorCode: doctorCodeForTest,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('already been redeemed');
  });
});

describe('Medications', () => {
  let medicationId = '';
  const pUsername = 'test patient';

  test('POST /api/v1/medications — Doctor prescribes → 201', async () => {
    const res = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${doctorAccessToken}`)
      .send({
        patientUsername: pUsername,
        name: 'Metformin',
        dosage: '500mg',
        timeSlots: [{ slot: 'Morning', time: '08:00 AM' }, { slot: 'Evening', time: '06:00 PM' }],
        nfcCode: 'NFC-TEST-001',
        criticality: 'high',
        category: 'Antidiabetic',
      });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Metformin');
    medicationId = res.body.id;
  });

  test('POST /api/v1/medications — Patient cannot prescribe → 403', async () => {
    const res = await request
      .post('/api/v1/medications')
      .set('Authorization', `Bearer ${patientAccessToken}`)
      .send({ patientUsername: pUsername, name: 'Test', dosage: '10mg', timeSlots: [{ slot: 'Morning', time: '08:00 AM' }], nfcCode: 'NFC-002' });
    expect(res.status).toBe(403);
  });

  test('GET /api/v1/medications?patientUsername=... → list medications', async () => {
    const res = await request
      .get(`/api/v1/medications?patientUsername=${encodeURIComponent(pUsername)}`)
      .set('Authorization', `Bearer ${patientAccessToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
    expect(res.body[0].timeSlots).toBeDefined();
  });

  test('POST /api/v1/medications/:id/confirm → intake confirmed', async () => {
    const res = await request
      .post(`/api/v1/medications/${medicationId}/confirm`)
      .set('Authorization', `Bearer ${patientAccessToken}`)
      .send({ slot: 'Morning', nfcTag: 'NFC-TEST-001', confirmationMethod: 'nfc' });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.medication.pillsRemaining).toBe(29); // 30 - 1
  });

  test('DELETE /api/v1/medications/:id — Doctor deletes → 200', async () => {
    const res = await request
      .delete(`/api/v1/medications/${medicationId}`)
      .set('Authorization', `Bearer ${doctorAccessToken}`);
    expect(res.status).toBe(200);
  });
});

describe('Wellness', () => {
  const pUsername = 'test patient';

  test('POST /api/v1/wellness — Submit check-in → 201', async () => {
    const res = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patientAccessToken}`)
      .send({
        patientUsername: pUsername,
        mood: 'Good',
        symptoms: [],
        sleepQuality: 'Good',
        appetite: 'Normal',
        painLevel: 0,
      });
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
  });

  test('GET /api/v1/wellness?patientUsername=... → checkin data', async () => {
    const res = await request
      .get(`/api/v1/wellness?patientUsername=${encodeURIComponent(pUsername)}`)
      .set('Authorization', `Bearer ${patientAccessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.isCheckedInToday).toBe(true);
  });

  test('POST /api/v1/wellness — High pain generates alert', async () => {
    const res = await request
      .post('/api/v1/wellness')
      .set('Authorization', `Bearer ${patientAccessToken}`)
      .send({
        patientUsername: pUsername,
        mood: 'Poor',
        symptoms: ['Chest pain', 'Dizziness'],
        sleepQuality: 'Poor',
        appetite: 'Poor',
        painLevel: 8,
      });
    expect(res.status).toBe(201);
    expect(res.body.checkin.alertGenerated).toBe(true);
  });
});

describe('Risk Assessment', () => {
  test('Unlinked caregiver cannot read patient risk → 403, linked caregiver succeeds → 200', async () => {
    const blocked = await request
      .get('/api/v1/risk?patientUsername=test+patient')
      .set('Authorization', `Bearer ${caregiverAccessToken}`);
    expect(blocked.status).toBe(403);

    const codeRes = await request
      .get('/api/v1/care-circle/link-code')
      .set('Authorization', `Bearer ${patientAccessToken}`);
    await request
      .post('/api/v1/care-circle/link')
      .set('Authorization', `Bearer ${caregiverAccessToken}`)
      .send({ code: codeRes.body.linkCode });

    const res = await request
      .get('/api/v1/risk?patientUsername=test+patient')
      .set('Authorization', `Bearer ${caregiverAccessToken}`);
    expect(res.status).toBe(200);
    expect(res.body.assessment.riskLevel).toBeDefined();
    expect(res.body.ruleEngineExplanation.triggeredRules).toBeDefined();
  });
});

describe('Hospital Endpoints', () => {
  test('GET /api/v1/hospital/list → hospital list (seeded if empty)', async () => {
    const res = await request.get('/api/v1/hospital/list');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.length).toBeGreaterThan(0);
  });

  test('GET /api/v1/hospital/doctors → doctor list', async () => {
    const res = await request
      .get('/api/v1/hospital/doctors')
      .set('Authorization', `Bearer ${adminAccessToken}`);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});

describe('Security — Unauthorized Access', () => {
  test('No token → 401 on protected route', async () => {
    const res = await request.get('/api/v1/medications');
    expect(res.status).toBe(401);
  });

  test('Caregiver cannot generate doctor codes → 403', async () => {
    const res = await request
      .post('/api/v1/hospital/generate-code')
      .set('Authorization', `Bearer ${caregiverAccessToken}`)
      .send({});
    expect(res.status).toBe(403);
  });

  test('Patient cannot add disease records → 403', async () => {
    const res = await request
      .post('/api/v1/hospital/patient-disease')
      .set('Authorization', `Bearer ${patientAccessToken}`)
      .send({ patientUsername: 'test patient', diseaseName: 'Test Disease' });
    expect(res.status).toBe(403);
  });
});

describe('404 Handling', () => {
  test('Unknown /api/v1 route → 404', async () => {
    const res = await request.get('/api/v1/nonexistent-endpoint');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Endpoint not found');
  });
});
