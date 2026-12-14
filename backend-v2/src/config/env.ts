import { z } from 'zod';
import dotenv from 'dotenv';
import path from 'path';

// Load .env from backend-v2 directory
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const positiveInt = (defaultVal: number) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? defaultVal : v),
    z.coerce.number().int().positive(),
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: positiveInt(5001),

  // PostgreSQL
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: z.enum(['auto', 'require', 'disable']).default('auto'),

  // JWT
  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 chars'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 chars'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),

  // CORS
  CORS_ORIGIN: z.string().default('http://localhost:8081'),

  // ML Service (optional — normalizes Render public host to https:// and internal hostport to http://)
  ML_SERVICE_URL: z
    .string()
    .optional()
    .default('http://localhost:8000')
    .transform((v) => {
      const trimmed = v.trim().replace(/\/+$/, '');
      if (!trimmed) return '';
      if (/^https?:\/\//i.test(trimmed)) return trimmed;
      const isInternalOrPort = /^(localhost|127\.0\.0\.1|ml-service)(:\d+)?$/i.test(trimmed) || /:\d+$/.test(trimmed);
      return isInternalOrPort ? `http://${trimmed}` : `https://${trimmed}`;
    }),
  ML_SERVICE_TIMEOUT_MS: positiveInt(5000),
  ML_API_KEY: z.string().optional().default(''),

  // Phase 5–8 — scheduler, SOS, push, deployment
  SCHEDULER_ENABLED: z.string().default('true').transform((v) => v !== 'false'),
  SCHEDULER_TICK_SECONDS: positiveInt(60),
  DOSE_GRACE_MINUTES: positiveInt(60),
  SOS_RENOTIFY_SECONDS: positiveInt(60),
  SOS_MAX_RENOTIFY: positiveInt(30),
  EXPO_PUSH_ENABLED: z.string().default('true').transform((v) => v !== 'false'),
  EXPO_ACCESS_TOKEN: z.string().optional(),
  DIGEST_WINDOW_MINUTES: positiveInt(30),
  DIGEST_MAX_DEFER_MINUTES: positiveInt(120),
  ADMIN_SIGNUP_CODE: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
export type Env = typeof env;
