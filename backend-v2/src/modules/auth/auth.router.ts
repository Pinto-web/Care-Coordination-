import { Router, Request, Response, NextFunction } from 'express';
import { authService } from './auth.service';
import { authRepository } from './auth.repository';
import { validate } from '../../middleware/validate';
import { authenticate, authorize } from '../../middleware/auth';
import { authLimiter } from '../../middleware/rateLimiter';
import { recordAuditLog } from '../../shared/audit';
import {
  signupSchema,
  loginSchema,
  refreshTokenSchema,
  logoutSchema,
  updateTimezoneSchema,
  changePasswordSchema,
} from '../../shared/schemas/auth.schema';

const router = Router();

// POST /api/v1/auth/signup
router.post(
  '/signup',
  authLimiter,
  validate(signupSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await authService.signup(req.body);
      await recordAuditLog({
        actorId: result.user.id,
        action: 'AUTH_SIGNUP',
        resourceType: 'user',
        resourceId: result.user.id,
        req,
      });
      res.status(201).json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/auth/login
router.post(
  '/login',
  authLimiter,
  validate(loginSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await authService.login(req.body);
      await recordAuditLog({
        actorId: result.user.id,
        action: 'AUTH_LOGIN',
        resourceType: 'user',
        resourceId: result.user.id,
        req,
      });
      res.json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/auth/refresh
router.post(
  '/refresh',
  authLimiter,
  validate(refreshTokenSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await authService.refreshTokens(req.body.refreshToken);
      res.json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/auth/logout
router.post(
  '/logout',
  authenticate,
  validate(logoutSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await authService.logout(req.user!.userId, req.body?.refreshToken);
      await recordAuditLog({
        actorId: req.user!.userId,
        action: 'AUTH_LOGOUT',
        resourceType: 'user',
        resourceId: req.user!.userId,
        req,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/auth/me
router.get(
  '/me',
  authenticate,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const profile = await authService.getProfile(req.user!.userId);
      res.json(profile);
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /api/v1/auth/me/timezone
router.patch(
  '/me/timezone',
  authenticate,
  validate(updateTimezoneSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await authService.updateTimezone(req.user!.userId, req.body.timezone);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/v1/auth/change-password
router.post(
  '/change-password',
  authenticate,
  authLimiter,
  validate(changePasswordSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const result = await authService.changePassword(
        req.user!.userId,
        req.body.currentPassword,
        req.body.newPassword,
      );
      await recordAuditLog({
        actorId: req.user!.userId,
        action: 'PASSWORD_CHANGED',
        resourceType: 'user',
        resourceId: req.user!.userId,
        req,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

// GET /api/v1/auth/users?role=doctor
router.get(
  '/users',
  authenticate,
  authorize('doctor', 'hospital_admin'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { role } = req.query as { role?: string };
      const allowedRoles = ['patient', 'caregiver', 'doctor', 'hospital_admin'];
      if (role && !allowedRoles.includes(role)) {
        res.status(400).json({ error: 'Invalid role filter.' });
        return;
      }
      const isAdmin = req.user!.role === 'hospital_admin';
      if (!isAdmin && role && role !== 'patient') {
        res.status(403).json({ error: 'Only hospital administrators may list non-patient user accounts.' });
        return;
      }

      let userList = role
        ? await authRepository.findByRole(role)
        : await authRepository.findByRole('patient');

      if (!isAdmin) {
        const caller = await authRepository.findById(req.user!.userId);
        const callerHospital = (caller?.hospital ?? 'General Hospital').trim().toLowerCase();
        userList = userList.filter((u) => {
          const sameHospital = (u.hospital ?? 'General Hospital').trim().toLowerCase() === callerHospital;
          const assignedToMe = (u.assignedDoctorEmail ?? '').toLowerCase() === req.user!.email.toLowerCase();
          return sameHospital || assignedToMe;
        });
      }

      // Strip password hashes, link codes, and doctor codes for non-admins
      const safe = userList.map(({ passwordHash: _ph, linkCode: _lc, doctorCode, ...u }) => ({
        ...u,
        ...(isAdmin ? { doctorCode } : {}),
      }));
      res.json(safe);
    } catch (err) {
      next(err);
    }
  }
);

export default router;
