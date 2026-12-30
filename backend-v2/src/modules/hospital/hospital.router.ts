import { Router, Request, Response, NextFunction } from 'express';
import { getDb } from '../../db';
import {
  users, doctorCodes, adminInvitations, hospitals, patientDoctorAssignments, patientDiseases, patientAllergies,
  medications, medicationTimeSlots, sideEffectReports, adherenceLogs, wellnessCheckins,
  riskAssessments, caregiverAlerts, clinicalEvents, clinicalNotes, careLinks,
  appointments, auditLogs,
} from '../../db/schema';
import { eq, and, ilike, inArray, gte, desc, sql, isNull } from 'drizzle-orm';
import { randomInt } from 'crypto';
import { evaluateMedicationSafety } from '@medcare/care-engine';
import { authenticate, authorize } from '../../middleware/auth';
import { careCircleService } from '../care-circle/care-circle.service';
import { recordClinicalEvent } from '../coordinator/coordinator.service';
import { validate } from '../../middleware/validate';
import { validateUuidParam } from '../../middleware/validateUuid';
import { recordAuditLog } from '../../shared/audit';
import { getLocalClock, resolveTimeZone, shiftDateStr, weekdayShort } from '../../shared/timezone';
import {
  addDoctorSchema, generateCodeSchema, selectDoctorSchema,
  addDiseaseSchema, registerHospitalSchema, addClinicalNoteSchema,
  createAdminInvitationSchema, addAllergySchema, updateClinicalProfileSchema,
} from '../../shared/schemas/hospital.schema';

const router = Router();

// ─── Utility ──────────────────────────────────────────────────────────────────

function generateCode(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let result = '';
  for (let i = 0; i < 6; i++) result += chars.charAt(randomInt(0, chars.length));
  return result;
}

async function generateUniqueCode(): Promise<string> {
  const db = getDb();
  let code = generateCode();
  let exists = await db.select().from(doctorCodes).where(eq(doctorCodes.code, code)).limit(1);
  while (exists.length > 0) {
    code = generateCode();
    exists = await db.select().from(doctorCodes).where(eq(doctorCodes.code, code)).limit(1);
  }
  return code;
}

// ─── Hospital List ─────────────────────────────────────────────────────────────

// GET /api/v1/hospital/list
router.get('/list', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    let hospitalList = await db.select().from(hospitals).orderBy(hospitals.name);

    // Seed defaults if empty
    if (hospitalList.length === 0) {
      const defaults = [
        { name: 'St. Jude Health System', city: 'Central City', address: '100 Healthcare Blvd' },
        { name: 'General City Hospital', city: 'Metropolitan', address: '450 Medical Park Way' },
        { name: 'Apex Heart & Senior Care Institute', city: 'City Center', address: '789 Care Drive' },
        { name: 'Metro Medical Center', city: 'Downtown', address: '12 5th Avenue' },
        { name: 'Sunrise Community Hospital', city: 'Westside', address: '304 Wellness Way' },
      ];
      hospitalList = await db.insert(hospitals).values(defaults).returning();
    }
    res.json(hospitalList);
  } catch (err) { next(err); }
});

// POST /api/v1/hospital/register
router.post('/register', authenticate, authorize('hospital_admin'), validate(registerHospitalSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { name, city, address } = req.body;
    const existing = await db.select().from(hospitals).where(ilike(hospitals.name, name)).limit(1);
    if (existing[0]) { res.json(existing[0]); return; }
    const [hospital] = await db.insert(hospitals).values({ name, city, address }).returning();
    res.status(201).json(hospital);
  } catch (err) { next(err); }
});

// ─── Doctor Management ─────────────────────────────────────────────────────────

// GET /api/v1/hospital/doctors?department=Cardiology&hospital=St.+Jude
router.get('/doctors', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { department, hospital } = req.query as { department?: string; hospital?: string };

    let doctorList = await db.select().from(users).where(eq(users.role, 'doctor'));
    if (department && department !== 'All') {
      doctorList = doctorList.filter(d => d.specialization === department);
    }
    if (hospital && hospital !== 'All') {
      doctorList = doctorList.filter(d => d.hospital?.toLowerCase() === hospital.toLowerCase());
    }

    // Enrich with patient counts
    const allPatients = await db.select({ id: users.id, patientUsername: users.patientUsername, assignedDoctorEmail: users.assignedDoctorEmail, assignedDoctorName: users.assignedDoctorName }).from(users).where(eq(users.role, 'patient'));
    const patientIdToUsername = new Map(allPatients.map(p => [p.id, p.patientUsername]));
    const allAssignments = await db.select().from(patientDoctorAssignments);
    const allMeds = await db.select({ patientUsername: medications.patientUsername, prescribedByDoctor: medications.prescribedByDoctor }).from(medications).where(eq(medications.active, true));

    const isAdmin = req.user!.role === 'hospital_admin';
    const enriched = doctorList.map(doc => {
      const docEmailLower = doc.email.toLowerCase();
      const docNameLower = doc.name.toLowerCase();

      const linkedViaAssignment = allAssignments
        .filter(a => a.doctorEmail.toLowerCase() === docEmailLower)
        .map(a => patientIdToUsername.get(a.patientId))
        .filter((u): u is string => !!u);
      const linkedViaPatient = allPatients
        .filter(p => (p.assignedDoctorEmail ?? '').toLowerCase() === docEmailLower || (p.assignedDoctorName ?? '').toLowerCase() === docNameLower)
        .map(p => p.patientUsername)
        .filter((u): u is string => !!u);
      const linkedViaMeds = allMeds
        .filter(m => m.prescribedByDoctor?.toLowerCase() === docNameLower)
        .map(m => m.patientUsername);

      const allLinked = [...new Set([...linkedViaAssignment, ...linkedViaPatient, ...linkedViaMeds])];

      const { passwordHash: _ph, linkCode: _lc, doctorCode, ...safeDoc } = doc;
      return {
        ...safeDoc,
        ...(isAdmin ? { doctorCode } : {}),
        patientCount: allLinked.length,
        ...(isAdmin ? { patientUsernames: allLinked } : {}),
      };
    });

    res.json(enriched);
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/doctors-by-hospital?hospital=St.+Jude&department=Cardiology
router.get('/doctors-by-hospital', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { hospital, department } = req.query as { hospital?: string; department?: string };
    let doctorList = await db.select().from(users).where(eq(users.role, 'doctor'));
    if (hospital && hospital !== 'All') doctorList = doctorList.filter(d => d.hospital?.toLowerCase() === hospital.toLowerCase());
    if (department && department !== 'All') doctorList = doctorList.filter(d => d.specialization === department);
    const isAdmin = req.user!.role === 'hospital_admin';
    res.json(doctorList.map(({ passwordHash: _ph, linkCode: _lc, doctorCode, ...d }) => ({
      ...d,
      ...(isAdmin ? { doctorCode } : {}),
    })));
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/doctors/:email/patients
router.get('/doctors/:email/patients', authenticate, authorize('doctor', 'hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const doctorEmail = (req.params['email'] as string).toLowerCase();
    if (req.user!.role === 'doctor' && req.user!.email.toLowerCase() !== doctorEmail) {
      res.status(403).json({ error: 'Doctors may only view their own assigned patient roster.' });
      return;
    }

    const doctorResult = await db.select().from(users).where(and(eq(users.email, doctorEmail), eq(users.role, 'doctor'))).limit(1);
    const doctor = doctorResult[0];

    // Find all patients assigned to this doctor
    const assignments = await db.select().from(patientDoctorAssignments).where(eq(patientDoctorAssignments.doctorEmail, doctorEmail));
    const assignedPatientIds = assignments.map(a => a.patientId);

    let patientList = assignedPatientIds.length > 0
      ? await db.select().from(users).where(and(eq(users.role, 'patient'), inArray(users.id, assignedPatientIds)))
      : [];

    // Also find via assignedDoctorEmail on user record
    const viaField = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.assignedDoctorEmail, doctorEmail)));
    const allPatientsRaw = [...patientList, ...viaField];
    const unique = new Map(allPatientsRaw.map(p => [p.id, p]));
    const allPatients = Array.from(unique.values());

    const pUsernames = allPatients.map(p => (p.patientUsername ?? p.email).toLowerCase());

    const [allMeds, allLogs] = await Promise.all([
      pUsernames.length > 0 ? db.select().from(medications).where(and(eq(medications.active, true), inArray(medications.patientUsername, pUsernames))) : [],
      pUsernames.length > 0 ? db.select().from(adherenceLogs).where(inArray(adherenceLogs.patientUsername, pUsernames)).orderBy(desc(adherenceLogs.confirmedAt)) : [],
    ]);

    const patientsList = allPatients.map(p => {
      const pKey = (p.patientUsername ?? p.email).toLowerCase();
      const meds = allMeds.filter(m => m.patientUsername === pKey);
      const logs = allLogs.filter(l => l.patientUsername === pKey);
      const taken = logs.filter(l => l.status === 'taken').length;
      const missed = logs.filter(l => l.status === 'missed').length;
      const denom = taken + missed;
      const { passwordHash: _ph, linkCode: _lc, ...safeP } = p;
      return { ...safeP, medications: meds, adherenceRate: denom > 0 ? Math.round((taken / denom) * 100) : 100, prescriptionsCount: meds.length };
    });

    res.json({
      doctor: doctor ? { name: doctor.name, email: doctor.email, specialization: doctor.specialization, doctorCode: doctor.doctorCode, phone: doctor.phone, hospital: doctor.hospital } : { email: doctorEmail },
      patients: patientsList,
    });
  } catch (err) { next(err); }
});

// ─── Patient–Doctor Assignment ─────────────────────────────────────────────────

// GET /api/v1/hospital/my-patients?doctorEmail=dr@example.com
router.get('/my-patients', authenticate, authorize('doctor', 'hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { doctorEmail, patientUsername } = req.query as { doctorEmail?: string; patientUsername?: string };

    if (req.user!.role === 'doctor') {
      if (doctorEmail && doctorEmail.toLowerCase() !== req.user!.email.toLowerCase()) {
        res.status(403).json({ error: 'Doctors may only view their own assigned patient roster.' });
        return;
      }
      if (patientUsername) {
        await careCircleService.assertCanAccessPatient(req.user!, patientUsername);
      }
    }

    let patientList: typeof users.$inferSelect[] = [];
    const effectiveDoctorEmail = req.user!.role === 'doctor'
      ? req.user!.email.toLowerCase()
      : doctorEmail?.toLowerCase();

    if (patientUsername) {
      patientList = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, patientUsername.toLowerCase())));
    } else if (effectiveDoctorEmail) {
      const assignments = await db.select().from(patientDoctorAssignments).where(eq(patientDoctorAssignments.doctorEmail, effectiveDoctorEmail));
      const ids = assignments.map(a => a.patientId);
      if (ids.length > 0) {
        patientList = await db.select().from(users).where(and(eq(users.role, 'patient'), inArray(users.id, ids)));
      }
      // Also via assignedDoctorEmail
      const viaField = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.assignedDoctorEmail, effectiveDoctorEmail)));
      const all = new Map([...patientList, ...viaField].map(p => [p.id, p]));
      patientList = Array.from(all.values());
    } else {
      // hospital_admin unscoped overview
      patientList = await db.select().from(users).where(eq(users.role, 'patient'));
    }

    const pUsernames = patientList.map(p => (p.patientUsername ?? p.email).toLowerCase());
    const [allMeds, allLogs] = await Promise.all([
      pUsernames.length > 0 ? db.select().from(medications).where(and(eq(medications.active, true), inArray(medications.patientUsername, pUsernames))) : [],
      pUsernames.length > 0 ? db.select().from(adherenceLogs).where(inArray(adherenceLogs.patientUsername, pUsernames)) : [],
    ]);

    const enriched = patientList.map(p => {
      const pKey = (p.patientUsername ?? p.email).toLowerCase();
      const meds = allMeds.filter(m => m.patientUsername === pKey);
      const logs = allLogs.filter(l => l.patientUsername === pKey);
      const taken = logs.filter(l => l.status === 'taken').length;
      const missed = logs.filter(l => l.status === 'missed').length;
      const denom = taken + missed;
      const { passwordHash: _ph, linkCode: _lc, ...safeP } = p;
      return { ...safeP, medications: meds, adherenceRate: denom > 0 ? Math.round((taken / denom) * 100) : 100, prescriptionsCount: meds.length };
    });

    res.json(enriched);
  } catch (err) { next(err); }
});

// POST /api/v1/hospital/select-doctor
router.post('/select-doctor', authenticate, validate(selectDoctorSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { patientUsername, email, hospital, doctorEmail, doctorName } = req.body;
    if (!patientUsername && !email) { res.status(400).json({ error: 'patientUsername or email required.' }); return; }

    const filter = email ? eq(users.email, email.toLowerCase()) : eq(users.patientUsername, patientUsername?.toLowerCase() ?? '');
    const patientResult = await db.select().from(users).where(and(filter, eq(users.role, 'patient'))).limit(1);
    const patient = patientResult[0];
    if (!patient) { res.status(404).json({ error: 'Patient not found.' }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, patient.patientUsername ?? '');

    // Add doctor to patient_doctor_assignments table (doctorName is read authoritatively from DB)
    if (doctorEmail) {
      const doctorUser = await db.select().from(users).where(and(eq(users.email, doctorEmail.toLowerCase()), eq(users.role, 'doctor'))).limit(1);
      if (!doctorUser[0]) { res.status(404).json({ error: 'Doctor not found.' }); return; }
      const existing = await db.select().from(patientDoctorAssignments).where(and(eq(patientDoctorAssignments.patientId, patient.id), eq(patientDoctorAssignments.doctorEmail, doctorEmail.toLowerCase()))).limit(1);
      if (!existing[0]) {
        await db.insert(patientDoctorAssignments).values({
          patientId: patient.id,
          doctorEmail: doctorEmail.toLowerCase(),
          doctorName: doctorUser[0].name,
          specialization: doctorUser[0].specialization ?? 'General Medicine',
          hospital: hospital ?? doctorUser[0].hospital ?? 'General Hospital',
        });
      }
      // Update primary doctor and hospital affiliation on user record
      await db
        .update(users)
        .set({
          assignedDoctorEmail: doctorEmail.toLowerCase(),
          assignedDoctorName: doctorUser[0].name,
          hospital: hospital ?? doctorUser[0].hospital ?? patient.hospital,
          updatedAt: new Date(),
        })
        .where(eq(users.id, patient.id));
    }

    res.json({ success: true, message: `Doctor ${doctorName ?? doctorEmail} successfully added to care team.` });
  } catch (err) { next(err); }
});

// POST /api/v1/hospital/patient-disease
router.post('/patient-disease', authenticate, authorize('doctor', 'hospital_admin'), validate(addDiseaseSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { patientUsername, diseaseName, diagnosisDate, severity, notes, diagnosedByDoctor } = req.body;

    const patientResult = await db.select().from(users).where(eq(users.patientUsername, patientUsername)).limit(1);
    if (!patientResult[0]) { res.status(404).json({ error: `Patient "${patientUsername}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, patientUsername);

    const [disease] = await db.insert(patientDiseases).values({
      patientId: patientResult[0].id,
      diseaseName,
      diagnosisDate: diagnosisDate ? new Date(diagnosisDate) : new Date(),
      severity: severity as 'Mild' | 'Moderate' | 'Severe' | 'Chronic',
      notes: notes ?? '',
      diagnosedByDoctor: diagnosedByDoctor ?? 'Attending Doctor',
    }).returning();

    res.status(201).json({ success: true, disease, message: `Disease "${diseaseName}" added for patient ${patientResult[0].name}.` });
  } catch (err) { next(err); }
});

// ─── Doctor Codes ──────────────────────────────────────────────────────────────

// POST /api/v1/hospital/generate-code
router.post('/generate-code', authenticate, authorize('hospital_admin'), validate(generateCodeSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { hospitalName, specialization } = req.body;
    const code = await generateUniqueCode();
    const [codeDoc] = await db.insert(doctorCodes).values({ code, hospitalName, specialization }).returning();
    await recordAuditLog({ action: 'DOCTOR_CODE_GENERATED', resourceType: 'doctor_code', resourceId: codeDoc.id, req });
    res.status(201).json({ success: true, doctorCode: codeDoc });
  } catch (err) { next(err); }
});

// POST /api/v1/hospital/add-doctor
router.post('/add-doctor', authenticate, authorize('hospital_admin'), validate(addDoctorSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { name, email, phone, specialization, hospital } = req.body;

    const existing = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
    if (existing[0]) { res.status(400).json({ error: `A user with email "${email}" already exists.` }); return; }

    // Check if an unused code already exists for this doctor email
    let codeDoc = (await db.select().from(doctorCodes).where(and(eq(doctorCodes.usedByDoctorEmail, email.toLowerCase()), eq(doctorCodes.isUsed, false))).limit(1))[0];
    if (!codeDoc) {
      const code = await generateUniqueCode();
      const [inserted] = await db.insert(doctorCodes).values({ code, hospitalName: hospital, specialization, isUsed: false, usedByDoctorEmail: email.toLowerCase(), usedByDoctorName: name }).returning();
      codeDoc = inserted;
    }

    res.status(201).json({
      success: true,
      message: `Doctor verification code ${codeDoc.code} generated for ${name}. Provide this code to the doctor for first-time SIGN UP.`,
      doctor: { name, email: email.toLowerCase(), doctorCode: codeDoc.code, specialization, hospital, phone: phone ?? '' },
    });
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/codes?department=Cardiology
router.get('/codes', authenticate, authorize('hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { department } = req.query as { department?: string };
    let codes = await db.select().from(doctorCodes).orderBy(desc(doctorCodes.createdAt));
    if (department && department !== 'All') codes = codes.filter(c => c.specialization === department);
    res.json(codes);
  } catch (err) { next(err); }
});

// ─── Doctor Patient Dossier & Clinical Notes (Phase 6B) ────────────────────────

// GET /api/v1/hospital/patients/:patientUsername/dossier
router.get('/patients/:patientUsername/dossier', authenticate, authorize('doctor', 'hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const { dateStr: today } = getLocalClock(new Date(), patient.timezone);
    const cutoff30Str = shiftDateStr(today, -29);
    const cutoff7Str = shiftDateStr(today, -6);

    const [diseases, allergies, allMeds, logs30, checkins, riskRows, alerts, events, notes] = await Promise.all([
      db.select().from(patientDiseases).where(eq(patientDiseases.patientId, patient.id)).orderBy(desc(patientDiseases.createdAt)),
      db.select().from(patientAllergies).where(eq(patientAllergies.patientId, patient.id)).orderBy(desc(patientAllergies.createdAt)),
      db.select().from(medications).where(eq(medications.patientUsername, target)).orderBy(desc(medications.createdAt)),
      db.select().from(adherenceLogs).where(and(eq(adherenceLogs.patientUsername, target), gte(adherenceLogs.date, cutoff30Str))).orderBy(desc(adherenceLogs.createdAt)),
      db.select().from(wellnessCheckins).where(eq(wellnessCheckins.patientUsername, target)).orderBy(desc(wellnessCheckins.date)).limit(14),
      db.select().from(riskAssessments).where(eq(riskAssessments.patientUsername, target)).orderBy(desc(riskAssessments.evaluatedAt)).limit(10),
      db.select().from(caregiverAlerts).where(eq(caregiverAlerts.patientUsername, target)).orderBy(desc(caregiverAlerts.createdAt)).limit(30),
      db.select().from(clinicalEvents).where(eq(clinicalEvents.patientUsername, target)).orderBy(desc(clinicalEvents.createdAt)).limit(40),
      db.select().from(clinicalNotes).where(eq(clinicalNotes.patientUsername, target)).orderBy(desc(clinicalNotes.createdAt)).limit(50),
    ]);

    const medIds = allMeds.map(m => m.id);
    const slots = medIds.length > 0
      ? await db.select().from(medicationTimeSlots).where(inArray(medicationTimeSlots.medicationId, medIds))
      : [];
    const medsWithSlots = allMeds.map(m => ({ ...m, timeSlots: slots.filter(s => s.medicationId === m.id) }));

    const calcRate = (subset: typeof logs30) => {
      const taken = subset.filter(l => l.status === 'taken').length;
      const missed = subset.filter(l => l.status === 'missed').length;
      return taken + missed > 0 ? Math.round((taken / (taken + missed)) * 100) : 100;
    };

    const logs7 = logs30.filter(l => l.date >= cutoff7Str);
    const last7Days = [];
    for (let i = 6; i >= 0; i--) {
      const dateStr = shiftDateStr(today, -i);
      const dayLogs = logs7.filter(l => l.date === dateStr);
      const taken = dayLogs.filter(l => l.status === 'taken').length;
      last7Days.push({
        date: dateStr,
        dayName: weekdayShort(dateStr),
        taken,
        total: dayLogs.length,
        rate: dayLogs.length > 0 ? Math.round((taken / dayLogs.length) * 100) : 0,
        hasDoses: dayLogs.length > 0,
      });
    }

    const { passwordHash: _ph, linkCode: _lc, ...safePatient } = patient;
    res.json({
      patient: safePatient,
      diseases,
      allergies,
      medications: medsWithSlots,
      adherence: {
        rate7Days: calcRate(logs7),
        rate30Days: calcRate(logs30),
        taken30Days: logs30.filter(l => l.status === 'taken').length,
        missed30Days: logs30.filter(l => l.status === 'missed').length,
        last7Days,
        recentLogs: logs30.slice(0, 20),
      },
      wellnessCheckins: checkins,
      riskAssessment: riskRows[0] ?? null,
      riskHistory: riskRows,
      alerts,
      events,
      clinicalNotes: notes,
    });
  } catch (err) { next(err); }
});

// POST /api/v1/hospital/patients/:patientUsername/notes
router.post('/patients/:patientUsername/notes', authenticate, authorize('doctor', 'hospital_admin'), validate(addClinicalNoteSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const [author] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const [clinicalNote] = await db.insert(clinicalNotes).values({
      patientUsername: target,
      doctorId: req.user!.userId,
      doctorName: author?.name ?? 'Attending Physician',
      doctorEmail: author?.email ?? req.user!.email,
      category: req.body.category,
      note: req.body.note,
    }).returning();

    await recordClinicalEvent(
      target,
      'CLINICAL_NOTE_ADDED',
      { role: req.user!.role, id: req.user!.userId },
      { noteId: clinicalNote!.id, category: clinicalNote!.category, doctorName: clinicalNote!.doctorName },
    );

    res.status(201).json({ success: true, clinicalNote });
  } catch (err) { next(err); }
});

// ─── Patient Drug Allergies (Phase 15) ─────────────────────────────────────────

// GET /api/v1/hospital/patients/:patientUsername/allergies
router.get('/patients/:patientUsername/allergies', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const rows = await db
      .select()
      .from(patientAllergies)
      .where(eq(patientAllergies.patientId, patient.id))
      .orderBy(desc(patientAllergies.createdAt));

    res.json(rows);
  } catch (err) { next(err); }
});

// POST /api/v1/hospital/patients/:patientUsername/allergies
router.post('/patients/:patientUsername/allergies', authenticate, validate(addAllergySchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const [actor] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const [allergy] = await db.insert(patientAllergies).values({
      patientId: patient.id,
      allergen: req.body.allergen,
      reaction: req.body.reaction || null,
      severity: req.body.severity,
      notes: req.body.notes || null,
      recordedBy: actor?.name ?? req.user!.email,
    }).returning();

    await recordAuditLog({ action: 'ALLERGY_RECORDED', resourceType: 'patient_allergy', resourceId: allergy!.id, req });
    await recordClinicalEvent(
      target,
      'ALLERGY_RECORDED',
      { role: req.user!.role, id: req.user!.userId },
      { allergyId: allergy!.id, allergen: allergy!.allergen, severity: allergy!.severity, reaction: allergy!.reaction },
    );

    res.status(201).json({ success: true, allergy });
  } catch (err) { next(err); }
});

// DELETE /api/v1/hospital/patients/:patientUsername/allergies/:id — restricted to clinicians so caregivers cannot bypass safety blocks
router.delete('/patients/:patientUsername/allergies/:id', authenticate, authorize('doctor', 'hospital_admin'), validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const allergyId = req.params['id'] as string;
    const [deleted] = await db
      .delete(patientAllergies)
      .where(and(eq(patientAllergies.id, allergyId), eq(patientAllergies.patientId, patient.id)))
      .returning();

    if (!deleted) { res.status(404).json({ error: 'Allergy record not found.' }); return; }
    await recordAuditLog({ action: 'ALLERGY_REMOVED', resourceType: 'patient_allergy', resourceId: deleted.id, req });
    res.json({ success: true, id: deleted.id });
  } catch (err) { next(err); }
});

// ─── Patient Clinical Dosing Profile (Phase 16 — optional age, weightKg, eGFR) ─

// PATCH /api/v1/hospital/patients/:patientUsername/clinical-profile — clinician-only so eGFR/age guardrails cannot be disabled
router.patch('/patients/:patientUsername/clinical-profile', authenticate, authorize('doctor', 'hospital_admin'), validate(updateClinicalProfileSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const updates: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };
    if (req.body.age !== undefined) updates.age = req.body.age;
    if (req.body.weightKg !== undefined) updates.weightKg = req.body.weightKg;
    if (req.body.egfr !== undefined) updates.egfr = req.body.egfr;

    const [updated] = await db
      .update(users)
      .set(updates)
      .where(eq(users.id, patient.id))
      .returning({
        id: users.id,
        patientUsername: users.patientUsername,
        age: users.age,
        weightKg: users.weightKg,
        egfr: users.egfr,
      });

    await recordAuditLog({ action: 'CLINICAL_PROFILE_UPDATED', resourceType: 'patient', resourceId: patient.id, req });
    await recordClinicalEvent(
      target,
      'CLINICAL_PROFILE_UPDATED',
      { role: req.user!.role, id: req.user!.userId },
      { age: updated!.age, weightKg: updated!.weightKg, egfr: updated!.egfr },
    );

    res.json({ success: true, clinicalProfile: updated });
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/patients/:patientUsername/clinical-report — 1-tap 30-day Clinical Visit Summary (Share / Print)
router.get('/patients/:patientUsername/clinical-report', authenticate, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const target = decodeURIComponent(req.params['patientUsername'] as string).trim().toLowerCase();
    const [patient] = await db.select().from(users).where(and(eq(users.role, 'patient'), eq(users.patientUsername, target))).limit(1);
    if (!patient) { res.status(404).json({ error: `Patient "${target}" not found.` }); return; }
    await careCircleService.assertCanAccessPatient(req.user!, target);

    const { dateStr: today } = getLocalClock(new Date(), patient.timezone);
    const cutoff30Str = shiftDateStr(today, -29);
    const cutoff7Str = shiftDateStr(today, -6);

    const [diseases, allergies, activeMeds, logs30, checkins, riskRows, notes, upcomingAppts] = await Promise.all([
      db.select().from(patientDiseases).where(eq(patientDiseases.patientId, patient.id)),
      db.select().from(patientAllergies).where(eq(patientAllergies.patientId, patient.id)).orderBy(desc(patientAllergies.createdAt)),
      db.select().from(medications).where(and(eq(medications.patientUsername, target), eq(medications.active, true))),
      db.select().from(adherenceLogs).where(and(eq(adherenceLogs.patientUsername, target), gte(adherenceLogs.date, cutoff30Str))).orderBy(desc(adherenceLogs.date)),
      db.select().from(wellnessCheckins).where(and(eq(wellnessCheckins.patientUsername, target), gte(wellnessCheckins.date, cutoff30Str))).orderBy(desc(wellnessCheckins.date)).limit(30),
      db.select().from(riskAssessments).where(eq(riskAssessments.patientUsername, target)).orderBy(desc(riskAssessments.evaluatedAt)).limit(1),
      db.select().from(clinicalNotes).where(eq(clinicalNotes.patientUsername, target)).orderBy(desc(clinicalNotes.createdAt)).limit(10),
      db.select().from(appointments).where(and(eq(appointments.patientUsername, target), eq(appointments.status, 'scheduled'))).orderBy(appointments.scheduledAt).limit(10),
    ]);

    const calcRate = (subset: typeof logs30) => {
      const taken = subset.filter((l) => l.status === 'taken').length;
      const missed = subset.filter((l) => l.status === 'missed').length;
      return taken + missed > 0 ? Math.round((taken / (taken + missed)) * 100) : 100;
    };

    const logs7 = logs30.filter((l) => l.date >= cutoff7Str);
    const taken30 = logs30.filter((l) => l.status === 'taken').length;
    const missed30 = logs30.filter((l) => l.status === 'missed').length;
    const allSkipped = logs30.filter((l) => l.status === 'skipped');
    const skippedCount = allSkipped.length;
    const skippedLogs = allSkipped.slice(0, 10);
    const rate7 = calcRate(logs7);
    const rate30 = calcRate(logs30);
    const patientTz = resolveTimeZone(patient.timezone);

    const vitalsHistory = checkins
      .filter((c) => c.bpSystolic != null || c.bloodGlucose != null || c.spo2 != null || c.heartRate != null)
      .slice(0, 14)
      .map((c) => ({
        date: c.date,
        bpSystolic: c.bpSystolic,
        bpDiastolic: c.bpDiastolic,
        bloodGlucose: c.bloodGlucose,
        spo2: c.spo2,
        heartRate: c.heartRate,
      }));
    const latestVitals = vitalsHistory[0] ?? null;
    const risk = riskRows[0] ?? null;

    const lines: string[] = [
      `MEDCARE 30-DAY CLINICAL VISIT SUMMARY`,
      `Generated: ${today} (${patient.timezone})`,
      `Patient: ${patient.name} (@${patient.patientUsername})`,
      `Hospital: ${patient.hospital ?? 'General Hospital'} | Primary Doctor: ${patient.assignedDoctorName ?? 'Unassigned'}`,
      ...(patient.age != null || patient.weightKg != null || patient.egfr != null
        ? [`Clinical Profile: Age ${patient.age ?? '—'} yrs | Weight ${patient.weightKg ?? '—'} kg | eGFR ${patient.egfr ?? '—'} mL/min`]
        : []),
      ``,
      `ADHERENCE SUMMARY (Last 30 Days)`,
      `- 7-Day Adherence: ${rate7}% | 30-Day Adherence: ${rate30}%`,
      `- Taken: ${taken30} | Missed: ${missed30} | Skipped with reason: ${skippedCount}`,
      `- Current Risk Level: ${risk?.riskLevel ?? 'LOW'} (Score ${risk?.riskScore ?? 12})`,
      ``,
      `ACTIVE MEDICATIONS (${activeMeds.length})`,
      ...(activeMeds.length > 0
        ? activeMeds.map((m) => `- ${m.name} ${m.dosage} [${(m.criticality ?? 'medium').toUpperCase()}] — ${m.pillsRemaining ?? 0} pills remaining`)
        : ['- None recorded']),
    ];

    if (allergies.length > 0) {
      lines.push(
        ``,
        `KNOWN ALLERGIES (${allergies.length})`,
        ...allergies.map((a) => `- ${a.allergen} [${a.severity}]${a.reaction ? ` — ${a.reaction}` : ''}`),
      );
    }

    if (latestVitals) {
      lines.push(
        ``,
        `LATEST VITALS (${latestVitals.date})`,
        `- BP: ${latestVitals.bpSystolic ?? '—'}/${latestVitals.bpDiastolic ?? '—'} mmHg | Glucose: ${latestVitals.bloodGlucose ?? '—'} mg/dL | SpO2: ${latestVitals.spo2 ?? '—'}% | HR: ${latestVitals.heartRate ?? '—'} bpm`,
      );
    }

    if (skippedLogs.length > 0) {
      lines.push(
        ``,
        `SKIPPED DOSES WITH REASONS`,
        ...skippedLogs.map((s) => `- ${s.date} ${s.medicationName} (${s.slot}): ${s.skipReason ?? s.notes ?? 'Skipped'}`),
      );
    }

    if (notes.length > 0) {
      lines.push(
        ``,
        `RECENT CLINICAL NOTES`,
        ...notes.slice(0, 5).map((n) => `- [${n.category}] ${n.note} (Dr. ${n.doctorName})`),
      );
    }

    if (upcomingAppts.length > 0) {
      lines.push(
        ``,
        `UPCOMING APPOINTMENTS`,
        ...upcomingAppts.slice(0, 5).map((a) => `- ${new Date(a.scheduledAt).toLocaleString('en-US', { timeZone: patientTz })} (${patientTz}) — ${a.title}${a.doctorName ? ` (${a.doctorName})` : ''}`),
      );
    }

    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const summaryText = lines.join('\n');
    const clinicalProfileHtml =
      patient.age != null || patient.weightKg != null || patient.egfr != null
        ? `<p class="meta">Clinical Profile: Age <strong>${patient.age ?? '—'}</strong> yrs • Weight <strong>${patient.weightKg ?? '—'}</strong> kg • eGFR <strong>${patient.egfr ?? '—'}</strong> mL/min</p>`
        : '';
    const diseasesHtml =
      diseases.length > 0
        ? `<h2>Diagnosed Conditions (${diseases.length})</h2><ul>${diseases.map((d) => `<li><strong>${esc(d.diseaseName)}</strong> (${esc(d.severity ?? 'Moderate')})${d.notes ? ` — ${esc(d.notes)}` : ''}</li>`).join('')}</ul>`
        : '';
    const allergiesHtml =
      allergies.length > 0
        ? `<h2>Known Drug Allergies (${allergies.length})</h2><ul>${allergies.map((a) => `<li><strong>${esc(a.allergen)}</strong> [${esc(a.severity)}]${a.reaction ? ` — ${esc(a.reaction)}` : ''}</li>`).join('')}</ul>`
        : '';
    const printableHtml = `<!doctype html><html><head><meta charset="utf-8"><title>MedCare Clinical Summary — ${esc(patient.name)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;color:#1A2530;margin:24px;line-height:1.5}h1{color:#1F5E5B;margin:0 0 4px}h2{color:#334E68;border-bottom:1px solid #DCE3EA;padding-bottom:4px;margin-top:20px;font-size:15px}table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #DCE3EA;padding:6px 8px;text-align:left}th{background:#EEF1F5}.meta{color:#52606D;font-size:13px}</style></head><body><h1>MedCare 30-Day Clinical Visit Summary</h1><p class="meta"><strong>${esc(patient.name)}</strong> (@${esc(patient.patientUsername ?? target)}) • ${esc(patient.hospital ?? 'General Hospital')} • Generated ${esc(today)} (${esc(patientTz)})</p>${clinicalProfileHtml}<h2>Adherence & Risk</h2><p>7-Day Adherence: <strong>${rate7}%</strong> • 30-Day Adherence: <strong>${rate30}%</strong> (Taken ${taken30}, Missed ${missed30}, Skipped ${skippedCount}) • Risk: <strong>${esc(risk?.riskLevel ?? 'LOW')}</strong></p>${diseasesHtml}${allergiesHtml}<h2>Active Medications (${activeMeds.length})</h2><table><tr><th>Medication</th><th>Dosage</th><th>Criticality</th><th>Pills Left</th></tr>${activeMeds.map((m) => `<tr><td>${esc(m.name)}</td><td>${esc(m.dosage)}</td><td>${esc((m.criticality ?? 'medium').toUpperCase())}</td><td>${m.pillsRemaining ?? 0}</td></tr>`).join('')}</table>${vitalsHistory.length > 0 ? `<h2>Recent Vitals</h2><table><tr><th>Date</th><th>BP (mmHg)</th><th>Glucose (mg/dL)</th><th>SpO₂ (%)</th><th>HR (bpm)</th></tr>${vitalsHistory.slice(0, 7).map((v) => `<tr><td>${esc(v.date)}</td><td>${v.bpSystolic ?? '—'}/${v.bpDiastolic ?? '—'}</td><td>${v.bloodGlucose ?? '—'}</td><td>${v.spo2 ?? '—'}</td><td>${v.heartRate ?? '—'}</td></tr>`).join('')}</table>` : ''}</body></html>`;

    res.json({
      generatedAt: new Date().toISOString(),
      periodDays: 30,
      patient: {
        name: patient.name,
        patientUsername: patient.patientUsername,
        hospital: patient.hospital,
        assignedDoctorName: patient.assignedDoctorName,
        timezone: patient.timezone,
        age: patient.age,
        weightKg: patient.weightKg,
        egfr: patient.egfr,
      },
      adherence: { rate7Days: rate7, rate30Days: rate30, taken30Days: taken30, missed30Days: missed30, skippedCount },
      medications: activeMeds,
      diseases,
      allergies,
      latestVitals,
      vitalsHistory,
      riskAssessment: risk,
      clinicalNotes: notes,
      upcomingAppointments: upcomingAppts,
      skippedDoses: skippedLogs,
      summaryText,
      printableHtml,
    });
  } catch (err) { next(err); }
});

// ─── Hospital Admin Invitations (Phase 6C — separate from doctor codes) ────────

const ADMIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

async function generateUniqueAdminInviteCode(): Promise<string> {
  const db = getDb();
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = Array.from({ length: 8 }, () => ADMIN_CODE_ALPHABET[randomInt(ADMIN_CODE_ALPHABET.length)]).join('');
    const existing = await db.select({ id: adminInvitations.id }).from(adminInvitations).where(eq(adminInvitations.code, code)).limit(1);
    if (existing.length === 0) return code;
  }
  throw new Error('Could not generate unique admin invitation code.');
}

// POST /api/v1/hospital/admin-invitations
router.post('/admin-invitations', authenticate, authorize('hospital_admin'), validate(createAdminInvitationSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { hospitalName, invitedEmail, expiresInDays } = req.body as {
      hospitalName: string;
      invitedEmail?: string;
      expiresInDays: number;
    };
    const code = await generateUniqueAdminInviteCode();
    const [invitation] = await db.insert(adminInvitations).values({
      code,
      hospitalName,
      invitedEmail: invitedEmail?.trim() ? invitedEmail.trim().toLowerCase() : null,
      invitedByUserId: req.user!.userId,
      invitedByEmail: req.user!.email,
      expiresAt: sql`now() + (${expiresInDays} * interval '1 day')`,
    }).returning();

    await recordAuditLog({ action: 'ADMIN_INVITATION_CREATED', resourceType: 'admin_invitation', resourceId: invitation.id, req });
    res.status(201).json({ success: true, invitation });
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/admin-invitations
router.get('/admin-invitations', authenticate, authorize('hospital_admin'), async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const rows = await db
      .select({
        invitation: adminInvitations,
        isExpired: sql<boolean>`${adminInvitations.expiresAt} < now()`,
      })
      .from(adminInvitations)
      .orderBy(desc(adminInvitations.createdAt));

    res.json(rows.map(({ invitation, isExpired }) => ({
      ...invitation,
      status: invitation.isUsed ? 'used' : isExpired ? 'expired' : 'active',
    })));
  } catch (err) { next(err); }
});

// DELETE /api/v1/hospital/admin-invitations/:id (revoke an unused invitation)
router.delete('/admin-invitations/:id', authenticate, authorize('hospital_admin'), validateUuidParam(), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const [target] = await db.select().from(adminInvitations).where(eq(adminInvitations.id, req.params['id'] as string)).limit(1);
    if (!target) { res.status(404).json({ error: 'Admin invitation not found.' }); return; }
    if (target.isUsed) { res.status(400).json({ error: 'Cannot revoke an invitation that has already been redeemed.' }); return; }
    await db.delete(adminInvitations).where(eq(adminInvitations.id, target.id));
    await recordAuditLog({ action: 'ADMIN_INVITATION_REVOKED', resourceType: 'admin_invitation', resourceId: target.id, req });
    res.json({ success: true });
  } catch (err) { next(err); }
});

// ─── Phase 11: Hospital Admin Privacy-Safe Aggregate Overview & Directory ─────

// GET /api/v1/hospital/overview?hospital=...
router.get('/overview', authenticate, authorize('hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { hospital } = req.query as { hospital?: string };
    const filterHospital = hospital && hospital !== 'All' ? hospital.trim().toLowerCase() : null;

    const [allPatients, allDoctors, allHospitals] = await Promise.all([
      db
        .select({
          id: users.id,
          patientUsername: users.patientUsername,
          hospital: users.hospital,
          timezone: users.timezone,
        })
        .from(users)
        .where(eq(users.role, 'patient')),
      db.select({ id: users.id, hospital: users.hospital }).from(users).where(eq(users.role, 'doctor')),
      db.select({ id: hospitals.id }).from(hospitals),
    ]);

    const scopedPatients = filterHospital
      ? allPatients.filter((p) => (p.hospital ?? '').toLowerCase() === filterHospital)
      : allPatients;
    const scopedDoctors = filterHospital
      ? allDoctors.filter((d) => (d.hospital ?? '').toLowerCase() === filterHospital)
      : allDoctors;

    const pUsernames = scopedPatients
      .map((p) => p.patientUsername?.toLowerCase())
      .filter((u): u is string => !!u);

    const now = new Date();
    const todayByPatient = new Map<string, string>();
    const tzCache = new Map<string, string>();
    let minToday: string | null = null;
    for (const p of scopedPatients) {
      const u = p.patientUsername?.toLowerCase();
      if (!u) continue;
      const tzKey = p.timezone ?? '';
      let dateStr = tzCache.get(tzKey);
      if (!dateStr) {
        dateStr = getLocalClock(now, p.timezone).dateStr;
        tzCache.set(tzKey, dateStr);
      }
      todayByPatient.set(u, dateStr);
      if (!minToday || dateStr < minToday) minToday = dateStr;
    }
    const today = getLocalClock(now).dateStr;
    const queryFromDate = minToday ?? today;

    const [recentLogs, recentCheckins, risks, openAlertsRaw] = pUsernames.length > 0
      ? await Promise.all([
          db
            .select({ patientUsername: adherenceLogs.patientUsername, date: adherenceLogs.date, status: adherenceLogs.status })
            .from(adherenceLogs)
            .where(and(inArray(adherenceLogs.patientUsername, pUsernames), gte(adherenceLogs.date, queryFromDate))),
          db
            .select({ patientUsername: wellnessCheckins.patientUsername, date: wellnessCheckins.date })
            .from(wellnessCheckins)
            .where(and(inArray(wellnessCheckins.patientUsername, pUsernames), gte(wellnessCheckins.date, queryFromDate))),
          db
            .select({ patientUsername: riskAssessments.patientUsername, riskLevel: riskAssessments.riskLevel })
            .from(riskAssessments)
            .where(inArray(riskAssessments.patientUsername, pUsernames)),
          db
            .select({ severity: caregiverAlerts.severity, triggerType: caregiverAlerts.triggerType })
            .from(caregiverAlerts)
            .where(and(inArray(caregiverAlerts.patientUsername, pUsernames), isNull(caregiverAlerts.resolvedAt))),
        ])
      : [[], [], [], []];

    const todayLogs = recentLogs.filter((l) => l.date === todayByPatient.get(l.patientUsername.toLowerCase()));
    const todayCheckins = recentCheckins.filter((c) => c.date === todayByPatient.get(c.patientUsername.toLowerCase()));

    const takenToday = todayLogs.filter((l) => l.status === 'taken').length;
    const missedToday = todayLogs.filter((l) => l.status === 'missed').length;
    const todayAdherencePct = takenToday + missedToday > 0
      ? Math.round((takenToday / (takenToday + missedToday)) * 100)
      : 100;

    const checkedInPatients = new Set(todayCheckins.map((c) => c.patientUsername)).size;
    const todayCheckinCompletionPct = scopedPatients.length > 0
      ? Math.round((checkedInPatients / scopedPatients.length) * 100)
      : 0;

    const riskDistribution = { LOW: 0, MEDIUM: 0, HIGH: 0, CRITICAL: 0 };
    for (const r of risks) {
      if (r.riskLevel in riskDistribution) {
        riskDistribution[r.riskLevel as keyof typeof riskDistribution]++;
      }
    }

    const openAlerts = {
      total: openAlertsRaw.length,
      LOW: openAlertsRaw.filter((a) => a.severity === 'LOW').length,
      MEDIUM: openAlertsRaw.filter((a) => a.severity === 'MEDIUM').length,
      HIGH: openAlertsRaw.filter((a) => a.severity === 'HIGH').length,
      CRITICAL: openAlertsRaw.filter((a) => a.severity === 'CRITICAL').length,
      activeSos: openAlertsRaw.filter((a) => a.triggerType === 'SOS').length,
    };

    res.json({
      scope: filterHospital ?? 'all',
      enrolledPatients: scopedPatients.length,
      totalDoctors: scopedDoctors.length,
      totalHospitals: allHospitals.length,
      today: {
        date: today,
        adherencePct: todayAdherencePct,
        takenDoses: takenToday,
        missedDoses: missedToday,
        checkedInPatients,
        checkinCompletionPct: todayCheckinCompletionPct,
      },
      riskDistribution,
      openAlerts,
      privacyNotice: 'Aggregate operational metrics only. Individual prescriptions, diagnoses, and clinical notes are excluded by policy.',
    });
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/patients-directory?hospital=... (strictly non-clinical projection)
router.get('/patients-directory', authenticate, authorize('hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { hospital } = req.query as { hospital?: string };
    const filterHospital = hospital && hospital !== 'All' ? hospital.trim().toLowerCase() : null;

    const [patients, links] = await Promise.all([
      db
        .select({
          id: users.id,
          name: users.name,
          patientUsername: users.patientUsername,
          hospital: users.hospital,
          assignedDoctorName: users.assignedDoctorName,
          timezone: users.timezone,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(eq(users.role, 'patient'))
        .orderBy(desc(users.createdAt)),
      db.select({ patientId: careLinks.patientId }).from(careLinks),
    ]);

    const linkCounts = new Map<string, number>();
    for (const l of links) {
      linkCounts.set(l.patientId, (linkCounts.get(l.patientId) ?? 0) + 1);
    }

    const filtered = filterHospital
      ? patients.filter((p) => (p.hospital ?? '').toLowerCase() === filterHospital)
      : patients;

    res.json(filtered.map((p) => ({
      ...p,
      caregiverCount: linkCounts.get(p.id) ?? 0,
    })));
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/safety-queue — Phase 21 Doctor Medication-Review & Deprescribing Queue
router.get('/safety-queue', authenticate, authorize('doctor'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const docEmail = req.user!.email.toLowerCase();
    const [docUser] = await db.select({ name: users.name }).from(users).where(eq(users.id, req.user!.userId)).limit(1);
    const docNameLower = (docUser?.name ?? '').toLowerCase();

    const [allPatients, assignments] = await Promise.all([
      db
        .select({
          id: users.id,
          name: users.name,
          patientUsername: users.patientUsername,
          assignedDoctorEmail: users.assignedDoctorEmail,
          assignedDoctorName: users.assignedDoctorName,
          age: users.age,
          weightKg: users.weightKg,
          egfr: users.egfr,
        })
        .from(users)
        .where(eq(users.role, 'patient')),
      db
        .select({ patientId: patientDoctorAssignments.patientId })
        .from(patientDoctorAssignments)
        .where(sql`lower(${patientDoctorAssignments.doctorEmail}) = ${docEmail}`),
    ]);

    const assignedIds = new Set(assignments.map((a) => a.patientId));
    const myPatients = allPatients.filter(
      (p) =>
        p.patientUsername &&
        (assignedIds.has(p.id) ||
          (p.assignedDoctorEmail ?? '').toLowerCase() === docEmail ||
          (docNameLower && (p.assignedDoctorName ?? '').toLowerCase() === docNameLower)),
    );

    if (myPatients.length === 0) {
      res.json({ totalFlagged: 0, items: [] });
      return;
    }

    const usernames = myPatients.map((p) => p.patientUsername!.toLowerCase());
    const patientIds = myPatients.map((p) => p.id);

    const [allMeds, allDiseases, allAllergies, allUnreviewedSideEffects] = await Promise.all([
      db
        .select()
        .from(medications)
        .where(and(inArray(medications.patientUsername, usernames), eq(medications.active, true))),
      db.select().from(patientDiseases).where(inArray(patientDiseases.patientId, patientIds)),
      db.select().from(patientAllergies).where(inArray(patientAllergies.patientId, patientIds)),
      db
        .select()
        .from(sideEffectReports)
        .where(and(inArray(sideEffectReports.patientUsername, usernames), isNull(sideEffectReports.reviewedAt)))
        .orderBy(desc(sideEffectReports.createdAt)),
    ]);

    const medIds = allMeds.map((m) => m.id);
    const allSlots = medIds.length > 0
      ? await db.select().from(medicationTimeSlots).where(inArray(medicationTimeSlots.medicationId, medIds))
      : [];
    const slotsByMed = new Map<string, Array<{ slot: 'Morning' | 'Afternoon' | 'Evening' | 'Night'; time: string }>>();
    for (const s of allSlots) {
      const list = slotsByMed.get(s.medicationId) ?? [];
      list.push({ slot: s.slot, time: s.time });
      slotsByMed.set(s.medicationId, list);
    }

    const items = [];
    for (const pat of myPatients) {
      const uname = pat.patientUsername!.toLowerCase();
      const patMeds = allMeds.filter((m) => m.patientUsername.toLowerCase() === uname);
      const unreviewedSideEffects = allUnreviewedSideEffects
        .filter((se) => se.patientUsername.toLowerCase() === uname)
        .map((se) => ({
          id: se.id,
          symptom: se.symptom,
          severity: se.severity,
          linkedMedicationName: se.linkedMedicationName,
          isRecentMedChange: se.isRecentMedChange,
          createdAt: se.createdAt,
        }));
      if (patMeds.length === 0 && unreviewedSideEffects.length === 0) continue;

      const patDiseases = allDiseases
        .filter((d) => d.patientId === pat.id)
        .map((d) => ({ diseaseName: d.diseaseName, severity: d.severity }));
      const patAllergies = allAllergies
        .filter((a) => a.patientId === pat.id)
        .map((a) => ({ allergen: a.allergen, reaction: a.reaction, severity: a.severity }));
      const clinicalProfile = { age: pat.age ?? null, weightKg: pat.weightKg ?? null, egfr: pat.egfr ?? null };

      const unreviewedOtcMedications = patMeds
        .filter((m) => /caregiver|otc/i.test(m.prescribedByDoctor) && !m.doctorReviewedAt)
        .map((m) => ({
          id: m.id,
          name: m.name,
          dosage: m.dosage,
          prescribedByDoctor: m.prescribedByDoctor,
          createdAt: m.createdAt,
        }));

      const polypharmacy = patMeds.length >= 5;

      // Deduplicated safety scan across the patient's active regimen (Beers / renal / interactions / allergies)
      const seenWarningKey = new Set<string>();
      const safetyWarnings: Array<{ medicationId: string; medicationName: string; type: string; severity: string; summary: string }> = [];

      for (let i = 0; i < patMeds.length; i++) {
        const cand = patMeds[i]!;
        if (cand.doctorReviewedAt) continue; // already reviewed & approved by doctor
        const others = patMeds
          .filter((_, idx) => idx !== i)
          .map((m) => ({
            name: m.name,
            dosage: m.dosage,
            timeSlots: slotsByMed.get(m.id) ?? [],
          }));
        const resSafety = evaluateMedicationSafety({
          candidateDrug: cand.name,
          candidateDosage: cand.dosage,
          candidateTimeSlots: slotsByMed.get(cand.id) ?? [],
          activeMedications: others,
          diseases: patDiseases,
          allergies: patAllergies,
          clinicalProfile,
        });
        for (const w of resSafety.warnings) {
          const key = `${w.type}:${w.summary}`;
          if (seenWarningKey.has(key)) continue;
          seenWarningKey.add(key);
          safetyWarnings.push({
            medicationId: cand.id,
            medicationName: cand.name,
            type: w.type,
            severity: w.severity,
            summary: w.summary,
          });
        }
      }

      const flags: string[] = [];
      if (unreviewedSideEffects.length > 0) {
        const sevCount = unreviewedSideEffects.filter((s) => s.severity === 'Severe').length;
        flags.push(
          sevCount > 0
            ? `${sevCount} SEVERE side effect${sevCount > 1 ? 's' : ''}`
            : `${unreviewedSideEffects.length} unreviewed side effect${unreviewedSideEffects.length > 1 ? 's' : ''}`,
        );
      }
      if (unreviewedOtcMedications.length > 0) flags.push(`${unreviewedOtcMedications.length} unreviewed OTC`);
      if (polypharmacy) flags.push(`Polypharmacy (${patMeds.length} active meds)`);
      const highCount = safetyWarnings.filter((w) => w.severity === 'HIGH').length;
      if (highCount > 0) flags.push(`${highCount} HIGH safety alert${highCount > 1 ? 's' : ''}`);
      else if (safetyWarnings.length > 0) flags.push(`${safetyWarnings.length} safety caution${safetyWarnings.length > 1 ? 's' : ''}`);

      if (flags.length === 0) continue;

      const severeSeCount = unreviewedSideEffects.filter((s) => s.severity === 'Severe').length;
      const priorityScore =
        severeSeCount * 12 +
        (unreviewedSideEffects.length - severeSeCount) * 6 +
        highCount * 10 +
        unreviewedOtcMedications.length * 5 +
        (polypharmacy ? 3 : 0) +
        safetyWarnings.length;
      items.push({
        patientId: pat.id,
        patientName: pat.name,
        patientUsername: uname,
        age: pat.age,
        egfr: pat.egfr,
        activeMedicationCount: patMeds.length,
        polypharmacy,
        priorityScore,
        flags,
        unreviewedOtcMedications,
        unreviewedSideEffects: unreviewedSideEffects.slice(0, 5),
        safetyWarnings: safetyWarnings.slice(0, 6),
      });
    }

    items.sort((a, b) => b.priorityScore - a.priorityScore);
    res.json({ totalFlagged: items.length, items });
  } catch (err) { next(err); }
});

// GET /api/v1/hospital/audit-logs?action=...&limit=100 — Read-only Admin Security Audit Log Viewer
router.get('/audit-logs', authenticate, authorize('hospital_admin'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const db = getDb();
    const { action, limit: limitStr } = req.query as { action?: string; limit?: string };
    const limit = Math.min(Math.max(Number(limitStr) || 100, 1), 500);

    const rows = action?.trim()
      ? await db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.action, action.trim()))
          .orderBy(desc(auditLogs.createdAt))
          .limit(limit)
      : await db
          .select()
          .from(auditLogs)
          .orderBy(desc(auditLogs.createdAt))
          .limit(limit);

    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const actorIds = Array.from(new Set(rows.map((r) => r.actorId).filter((id): id is string => !!id && uuidRe.test(id))));
    const actorRows = actorIds.length > 0
      ? await db
          .select({ id: users.id, name: users.name, email: users.email, role: users.role })
          .from(users)
          .where(inArray(users.id, actorIds))
      : [];
    const actorMap = new Map(actorRows.map((a) => [a.id, a]));

    res.json(rows.map((r) => {
      const actor = r.actorId ? actorMap.get(r.actorId) : undefined;
      return {
        ...r,
        actorName: actor?.name ?? null,
        actorEmail: actor?.email ?? null,
        actorRole: actor?.role ?? null,
      };
    }));
  } catch (err) { next(err); }
});

export default router;
