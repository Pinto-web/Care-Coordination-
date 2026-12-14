import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { env } from './config/env';
import { getDb, getPool, closeDb } from './db';
import { generalLimiter } from './middleware/rateLimiter';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';

// ─── Route Modules ─────────────────────────────────────────────────────────────
import authRouter from './modules/auth/auth.router';
import medicationsRouter from './modules/medications/medications.router';
import adherenceRouter from './modules/adherence/adherence.router';
import riskRouter from './modules/risk/risk.router';
import wellnessRouter from './modules/wellness/wellness.router';
import caregiverRouter from './modules/caregiver/caregiver.router';
import hospitalRouter from './modules/hospital/hospital.router';
import medicalInfoRouter from './modules/medical-info/medical-info.router';
import sosRouter from './modules/sos/sos.router';
import careCircleRouter from './modules/care-circle/care-circle.router';
import notificationsRouter from './modules/notifications/notifications.router';
import recordsRouter from './modules/records/records.router';
import { schedulerService } from './modules/scheduler/scheduler.service';

const app = express();
app.set('trust proxy', 1);

// ─── Security Middleware ───────────────────────────────────────────────────────

app.use(helmet({
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
    },
  },
}));

app.use(cors({
  // In development, accept all origins — Expo Go (native) sends no Origin header.
  // In production, restrict to env.CORS_ORIGIN list.
  origin: env.NODE_ENV === 'development'
    ? true
    : env.CORS_ORIGIN.split(',').map(o => o.trim()),
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Client-Uuid'],
  credentials: true,
}));


app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ─── Health Check (exempt from rate limiting) ──────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({
    status: 'healthy',
    service: 'MedCare API v2',
    version: '2.0.0',
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
  });
});

// ─── API v1 Routes ─────────────────────────────────────────────────────────────

app.use('/api', generalLimiter);

app.use('/api/v1/auth', authRouter);
app.use('/api/v1/medications', medicationsRouter);
app.use('/api/v1/adherence', adherenceRouter);
app.use('/api/v1/risk', riskRouter);
app.use('/api/v1/wellness', wellnessRouter);
app.use('/api/v1/caregiver', caregiverRouter);
app.use('/api/v1/hospital', hospitalRouter);
app.use('/api/v1/medical-info', medicalInfoRouter);
app.use('/api/v1/sos', sosRouter);
app.use('/api/v1/care-circle', careCircleRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/records', recordsRouter);

// ─── 404 and Error Handling ────────────────────────────────────────────────────

app.use('/api', notFoundHandler);
app.use(errorHandler);

// ─── Server Bootstrap ──────────────────────────────────────────────────────────

async function bootstrap() {
  try {
    // Verify real database connectivity before accepting traffic
    getDb();
    await getPool().query('SELECT 1');
    console.log('✅ Connected to PostgreSQL via Drizzle ORM');
    console.log(`📡 MedCare API v2 starting on port ${env.PORT}...`);

    const server = app.listen(env.PORT, () => {
      console.log(`🚀 Server running: http://localhost:${env.PORT}`);
      console.log(`🏥 Health check: http://localhost:${env.PORT}/health`);
      console.log(`🔐 Auth API: http://localhost:${env.PORT}/api/v1/auth`);
    });

    const stopScheduler = schedulerService.start();

    // Graceful shutdown with 10s force-exit safety timeout
    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.log(`\n📴 ${signal} received. Shutting down gracefully...`);
      stopScheduler();

      const forceExit = setTimeout(() => {
        console.error('⚠️  Graceful shutdown timed out after 10s; forcing exit.');
        process.exit(1);
      }, 10_000);
      forceExit.unref();

      server.close(async () => {
        try {
          await closeDb();
          console.log('✅ Database connections closed.');
        } finally {
          clearTimeout(forceExit);
          process.exit(0);
        }
      });
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

  } catch (err) {
    console.error('❌ Failed to start server:', err);
    process.exit(1);
  }
}

if (env.NODE_ENV !== 'test') {
  void bootstrap();
}

export default app; // exported for Supertest
