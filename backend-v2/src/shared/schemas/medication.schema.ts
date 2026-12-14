import { z } from 'zod';

export const timeSlotSchema = z.object({
  slot: z.enum(['Morning', 'Afternoon', 'Evening', 'Night']),
  time: z.string().min(1, 'Time is required'),
});

export const createMedicationSchema = z.object({
  patientUsername: z.string().min(1, 'Patient username is required').toLowerCase(),
  prescribedByDoctor: z.string().optional(),
  name: z.string().min(1, 'Medication name is required'),
  dosage: z.string().min(1, 'Dosage is required'),
  category: z.string().optional().default('General'),
  instructions: z.string().optional().default('Take with water'),
  mealRelation: z.enum(['Before Meal', 'After Meal', 'With Meal', 'Empty Stomach', 'Anytime']).optional().default('After Meal'),
  timeSlots: z
    .array(timeSlotSchema)
    .min(1, 'At least one time slot is required')
    .refine(
      (slots) => new Set(slots.map((s) => s.slot)).size === slots.length,
      'Duplicate time slots are not allowed for the same medication',
    ),
  totalPills: z.number().int().positive().optional().default(30),
  pillsRemaining: z.number().int().nonnegative().optional(),
  refillThreshold: z.number().int().positive().optional().default(7),
  criticality: z.enum(['low', 'medium', 'high', 'critical']).optional().default('medium'),
  nfcCode: z.string().min(1, 'NFC code is required'),
  color: z.string().optional().default('#0D9488'),
  shape: z.string().optional().default('Round Pill'),
  overrideReason: z.string().trim().min(5, 'Clinical override reason must be at least 5 characters').max(500).optional(),
});

export const updateMedicationSchema = z.object({
  name: z.string().min(1).optional(),
  dosage: z.string().min(1).optional(),
  category: z.string().optional(),
  instructions: z.string().optional(),
  mealRelation: z.enum(['Before Meal', 'After Meal', 'With Meal', 'Empty Stomach', 'Anytime']).optional(),
  totalPills: z.number().int().positive().optional(),
  pillsRemaining: z.number().int().nonnegative().optional(),
  refillThreshold: z.number().int().positive().optional(),
  criticality: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  color: z.string().optional(),
  shape: z.string().optional(),
  overrideReason: z.string().trim().min(5, 'Clinical override reason must be at least 5 characters').max(500).optional(),
}).strict();

export const confirmIntakeSchema = z.object({
  slot: z.enum(['Morning', 'Afternoon', 'Evening', 'Night']).optional(),
  nfcTag: z.string().optional(),
  confirmationMethod: z.enum(['nfc', 'manual', 'barcode', 'voice', 'caregiver_override']).optional().default('nfc'),
  notes: z.string().optional(),
});

export const refillSchema = z.object({
  amount: z.number().int().positive().optional().default(30),
});

export const checkInteractionsSchema = z.object({
  patientUsername: z.string().min(1, 'Patient username is required').toLowerCase(),
  medicationName: z.string().min(1, 'Medication name is required'),
  dosage: z.string().optional(),
  timeSlots: z.array(timeSlotSchema).optional(),
});

export const snoozeDoseSchema = z.object({
  slot: z.enum(['Morning', 'Afternoon', 'Evening', 'Night']),
  minutes: z.number().int().min(5).max(180).optional().default(30),
});

export const skipDoseSchema = z.object({
  slot: z.enum(['Morning', 'Afternoon', 'Evening', 'Night']),
  reason: z.string().trim().min(2, 'Please provide a brief skip reason').max(200),
});

export type CreateMedicationInput = z.infer<typeof createMedicationSchema>;
export type ConfirmIntakeInput = z.infer<typeof confirmIntakeSchema>;
