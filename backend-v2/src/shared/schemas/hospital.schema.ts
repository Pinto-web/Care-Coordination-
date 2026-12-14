import { z } from 'zod';

export const addDoctorSchema = z.object({
  name: z.string().min(1, 'Doctor name is required'),
  email: z.string().email('Invalid email').toLowerCase(),
  phone: z.string().optional(),
  specialization: z.string().optional().default('Geriatrics & Elderly Care'),
  hospital: z.string().optional().default('St. Jude Health System'),
});

export const generateCodeSchema = z.object({
  hospitalName: z.string().optional().default('St. Jude Health System'),
  specialization: z.string().optional().default('Geriatrics & Elderly Care'),
});

export const selectDoctorSchema = z.object({
  patientUsername: z.string().optional(),
  email: z.string().email().optional(),
  hospital: z.string().optional(),
  doctorEmail: z.string().email().optional(),
  doctorName: z.string().optional(),
});

export const addDiseaseSchema = z.object({
  patientUsername: z.string().min(1, 'Patient username is required').toLowerCase(),
  diseaseName: z.string().min(1, 'Disease name is required'),
  diagnosisDate: z
    .string()
    .refine((s) => !Number.isNaN(Date.parse(s)), 'Invalid diagnosisDate timestamp')
    .optional(),
  severity: z.enum(['Mild', 'Moderate', 'Severe', 'Chronic']).optional().default('Moderate'),
  notes: z.string().optional(),
  diagnosedByDoctor: z.string().optional(),
});

export const registerHospitalSchema = z.object({
  name: z.string().min(1, 'Hospital name is required'),
  city: z.string().optional(),
  address: z.string().optional(),
});

export const addClinicalNoteSchema = z.object({
  category: z.enum(['General', 'Medication', 'Risk Review', 'Follow-up']).optional().default('General'),
  note: z.string().trim().min(2, 'Clinical note cannot be empty').max(2000),
});

export const createAdminInvitationSchema = z.object({
  hospitalName: z.string().trim().min(1).max(150).optional().default('General Hospital'),
  invitedEmail: z.string().trim().email('Invalid email').toLowerCase().optional().or(z.literal('')),
  expiresInDays: z.number().int().min(1).max(30).optional().default(7),
});

export const addAllergySchema = z.object({
  allergen: z.string().trim().min(2, 'Allergen name is required').max(120),
  reaction: z.string().trim().max(240).optional().default(''),
  severity: z.enum(['Mild', 'Moderate', 'Severe']).optional().default('Moderate'),
  notes: z.string().trim().max(500).optional().default(''),
});

export const updateClinicalProfileSchema = z.object({
  age: z.number().int().min(1).max(125).nullable().optional(),
  weightKg: z.number().min(20).max(300).nullable().optional(),
  egfr: z.number().min(1).max(180).nullable().optional(),
});
