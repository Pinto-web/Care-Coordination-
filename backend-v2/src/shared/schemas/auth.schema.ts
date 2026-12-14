import { z } from 'zod';
import { isValidTimeZone } from '../timezone';

export const signupSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(100),
  email: z.string().email('Invalid email address').toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  role: z.enum(['patient', 'caregiver', 'doctor', 'hospital_admin']),
  phone: z.string().optional(),
  specialization: z.string().optional(),
  hospital: z.string().optional(),
  doctorCode: z.string().length(6, 'Doctor code must be exactly 6 characters').toUpperCase().optional(),
  adminInviteCode: z.string().min(4).max(64).optional(),
  relationshipToElderly: z.string().optional(),
  timezone: z.string().trim().refine((tz) => isValidTimeZone(tz), 'Invalid IANA timezone').optional(),
});

export const loginSchema = z.object({
  email: z.string().email('Invalid email address').toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

export const refreshTokenSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
});

export const logoutSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});

export const updateTimezoneSchema = z.object({
  timezone: z.string().trim().refine((tz) => isValidTimeZone(tz), 'Invalid IANA timezone'),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
