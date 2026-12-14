import { z } from 'zod';
import { isValidDateStr } from '../timezone';

export const wellnessCheckinSchema = z.object({
  patientUsername: z.string().min(1, 'Patient username is required').toLowerCase(),
  mood: z.enum(['Great', 'Good', 'Fair', 'Poor']).optional().default('Good'),
  symptoms: z.array(z.string()).optional().default([]),
  sleepQuality: z.enum(['Good', 'Fair', 'Poor']).optional().default('Good'),
  appetite: z.enum(['Normal', 'Low', 'Poor']).optional().default('Normal'),
  painLevel: z.number().int().min(0).max(10).optional().default(0),
  bpSystolic: z.number().int().min(50).max(260).nullable().optional(),
  bpDiastolic: z.number().int().min(30).max(160).nullable().optional(),
  bloodGlucose: z.number().int().min(20).max(600).nullable().optional(),
  spo2: z.number().int().min(50).max(100).nullable().optional(),
  heartRate: z.number().int().min(25).max(220).nullable().optional(),
  notes: z.string().optional().default(''),
  date: z.string().refine(isValidDateStr, 'Expected YYYY-MM-DD date').optional(), // defaults to today if omitted
});

export const patientUsernameQuerySchema = z.object({
  patientUsername: z.string().min(1, 'patientUsername is required').toLowerCase(),
  date: z.string().optional(),
});

export const acknowledgeAlertSchema = z.object({
  action: z.string().optional().default('Acknowledged & Contacted Resident'),
});

export const feedbackLabelEnum = z.enum(['acted', 'not_acted', 'not_relevant']);

export const resolveAlertSchema = z.object({
  note: z.string().max(500).optional(),
  feedbackLabel: feedbackLabelEnum.optional(),
});

export const alertFeedbackSchema = z.object({
  label: feedbackLabelEnum,
  note: z.string().max(500).optional(),
});

export const simulateMissedSchema = z.object({
  patientUsername: z.string().min(1, 'Patient username is required').toLowerCase(),
  date: z.string().refine(isValidDateStr, 'Expected YYYY-MM-DD date').optional(),
});

export type WellnessCheckinInput = z.infer<typeof wellnessCheckinSchema>;
