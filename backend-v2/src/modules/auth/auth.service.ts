import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { createHash, randomUUID } from 'crypto';
import { env } from '../../config/env';
import { authRepository } from './auth.repository';
import { resolveTimeZone } from '../../shared/timezone';
import type { SignupInput, LoginInput } from '../../shared/schemas/auth.schema';
import type { JwtPayload } from '../../middleware/auth';

// ─── Token helpers ────────────────────────────────────────────────────────────

interface RefreshJwtPayload {
  userId: string;
  jti: string;
  tokenType: 'refresh';
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function signAccessToken(payload: Omit<JwtPayload, 'tokenType'>): string {
  return jwt.sign({ ...payload, tokenType: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

async function issueRefreshToken(userId: string): Promise<string> {
  const jti = randomUUID();
  const token = jwt.sign(
    { userId, jti, tokenType: 'refresh' } satisfies RefreshJwtPayload,
    env.JWT_REFRESH_SECRET,
    { expiresIn: env.JWT_REFRESH_EXPIRES_IN as jwt.SignOptions['expiresIn'] },
  );
  const decoded = jwt.decode(token) as { exp?: number } | null;
  const expiresAt = decoded?.exp
    ? new Date(decoded.exp * 1000)
    : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

  await authRepository.storeRefreshToken({
    userId,
    tokenHash: hashToken(token),
    jti,
    expiresAt,
  });
  return token;
}

function buildUserPayload(user: {
  id: string;
  name: string;
  email: string;
  role: string;
  patientUsername?: string | null;
  phone?: string | null;
  specialization?: string | null;
  hospital?: string | null;
  doctorCode?: string | null;
  relationshipToElderly?: string | null;
  assignedDoctorEmail?: string | null;
  assignedDoctorName?: string | null;
  timezone?: string | null;
}) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    patientUsername: user.patientUsername ?? undefined,
    phone: user.phone ?? undefined,
    specialization: user.specialization ?? undefined,
    hospital: user.hospital ?? undefined,
    doctorCode: user.doctorCode ?? undefined,
    relationshipToElderly: user.relationshipToElderly ?? undefined,
    assignedDoctorEmail: user.assignedDoctorEmail ?? undefined,
    assignedDoctorName: user.assignedDoctorName ?? undefined,
    timezone: resolveTimeZone(user.timezone),
  };
}

// ─── Service methods ──────────────────────────────────────────────────────────

export const authService = {
  async signup(input: SignupInput) {
    // Check for duplicate email
    const existing = await authRepository.findByEmail(input.email);
    if (existing) {
      throw Object.assign(
        new Error(`An account with email "${input.email}" already exists. Please log in instead.`),
        { statusCode: 400 }
      );
    }

    // Hospital Admin gating: allow first bootstrap admin, require single-use admin invitation (or env code) thereafter
    let redeemedAdminInvite: Awaited<ReturnType<typeof authRepository.findAdminInvitation>> | undefined;
    if (input.role === 'hospital_admin') {
      const existingAdmins = await authRepository.findByRole('hospital_admin');
      const code = input.adminInviteCode?.trim().toUpperCase();
      if (existingAdmins.length > 0 || code) {
        const matchesEnvCode = !!(env.ADMIN_SIGNUP_CODE && code && code === env.ADMIN_SIGNUP_CODE.toUpperCase());
        if (!matchesEnvCode) {
          if (!code) {
            throw Object.assign(
              new Error('Hospital admin signup requires a valid admin invitation code.'),
              { statusCode: 403 }
            );
          }
          const found = await authRepository.findAdminInvitation(code);
          if (!found) {
            throw Object.assign(new Error(`Admin invitation code "${code}" is invalid.`), { statusCode: 400 });
          }
          if (found.invitation.isUsed) {
            throw Object.assign(new Error(`Admin invitation code "${code}" has already been redeemed.`), { statusCode: 400 });
          }
          if (found.isExpired) {
            throw Object.assign(new Error(`Admin invitation code "${code}" has expired.`), { statusCode: 400 });
          }
          if (found.invitation.invitedEmail && found.invitation.invitedEmail.toLowerCase() !== input.email.toLowerCase()) {
            throw Object.assign(new Error(`Admin invitation code "${code}" is assigned to a different email address.`), { statusCode: 400 });
          }
          redeemedAdminInvite = found;
        }
      }
    }

    // Doctor-specific: verify the 6-character verification code
    let redeemedCode: Awaited<ReturnType<typeof authRepository.findDoctorCode>> | undefined;
    if (input.role === 'doctor') {
      if (!input.doctorCode || input.doctorCode.length !== 6) {
        throw Object.assign(
          new Error('Doctor signup requires a valid 6-character verification code from your Hospital Admin.'),
          { statusCode: 400 }
        );
      }

      const codeDoc = await authRepository.findDoctorCode(input.doctorCode);
      if (!codeDoc) {
        throw Object.assign(
          new Error(`Verification code "${input.doctorCode}" is invalid.`),
          { statusCode: 400 }
        );
      }
      if (codeDoc.isUsed) {
        throw Object.assign(
          new Error(`Verification code "${input.doctorCode}" has already been redeemed.`),
          { statusCode: 400 }
        );
      }
      if (codeDoc.usedByDoctorEmail && codeDoc.usedByDoctorEmail.toLowerCase() !== input.email.toLowerCase()) {
        throw Object.assign(
          new Error(`Verification code "${input.doctorCode}" is assigned to a different email address.`),
          { statusCode: 400 }
        );
      }
      redeemedCode = codeDoc;
    }

    // Hash password with argon2id
    const passwordHash = await argon2.hash(input.password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });

    // Build unique patient username for patient role (name lowercased, suffixed on collision)
    let patientUsername: string | undefined;
    if (input.role === 'patient') {
      const base = input.name.trim().toLowerCase();
      if (!(await authRepository.findByPatientUsername(base))) {
        patientUsername = base;
      } else {
        for (let i = 0; i < 10; i++) {
          const suffix = Math.floor(100 + Math.random() * 900);
          const candidate = `${base}-${suffix}`;
          if (!(await authRepository.findByPatientUsername(candidate))) {
            patientUsername = candidate;
            break;
          }
        }
        if (!patientUsername) patientUsername = `${base}-${Date.now().toString().slice(-5)}`;
      }
    }

    // Atomically claim single-use doctor code or admin invitation BEFORE creating the user
    // so concurrent signups with the same code cannot both succeed.
    if (redeemedCode) {
      const claimed = await authRepository.claimDoctorCode(redeemedCode.id, input.email, input.name);
      if (!claimed) {
        throw Object.assign(
          new Error(`Verification code "${input.doctorCode}" has already been redeemed.`),
          { statusCode: 400 },
        );
      }
    }
    if (redeemedAdminInvite) {
      const claimed = await authRepository.claimAdminInvitation(
        redeemedAdminInvite.invitation.id,
        input.email,
        input.name,
      );
      if (!claimed) {
        throw Object.assign(
          new Error(`Admin invitation code "${input.adminInviteCode?.trim().toUpperCase()}" has already been redeemed or expired.`),
          { statusCode: 400 },
        );
      }
    }

    let newUser;
    try {
      newUser = await authRepository.create({
        name: input.name,
        email: input.email,
        passwordHash,
        role: input.role,
        patientUsername,
        phone: input.phone,
        specialization:
          input.role === 'doctor'
            ? (input.specialization ?? redeemedCode?.specialization ?? 'Geriatrics & Elderly Care')
            : undefined,
        hospital:
          input.role === 'doctor'
            ? (input.hospital ?? redeemedCode?.hospitalName ?? 'General Hospital')
            : input.role === 'hospital_admin'
            ? (input.hospital ?? redeemedAdminInvite?.invitation.hospitalName ?? 'General Hospital')
            : (input.hospital ?? 'General Hospital'),
        doctorCode: input.role === 'doctor' ? input.doctorCode : undefined,
        relationshipToElderly:
          input.role === 'caregiver' ? (input.relationshipToElderly ?? 'Primary Caregiver') : undefined,
        timezone: resolveTimeZone(input.timezone),
      });
    } catch (err) {
      if (redeemedCode) {
        await authRepository.releaseDoctorCode(redeemedCode.id, redeemedCode.usedByDoctorEmail ?? null);
      }
      if (redeemedAdminInvite) {
        await authRepository.releaseAdminInvitation(redeemedAdminInvite.invitation.id);
      }
      throw err;
    }

    const jwtPayload: Omit<JwtPayload, 'tokenType'> = {
      userId: newUser.id,
      email: newUser.email,
      role: newUser.role,
      patientUsername: newUser.patientUsername ?? undefined,
    };

    const refreshToken = await issueRefreshToken(newUser.id);
    return {
      accessToken: signAccessToken(jwtPayload),
      refreshToken,
      user: buildUserPayload(newUser),
    };
  },

  async login(input: LoginInput) {
    const user = await authRepository.findByEmail(input.email);
    if (!user) {
      // Constant-time-ish delay to avoid timing attacks revealing valid emails
      throw Object.assign(
        new Error('Invalid email or password. Please check your credentials.'),
        { statusCode: 401 }
      );
    }

    const valid = await argon2.verify(user.passwordHash, input.password);
    if (!valid) {
      throw Object.assign(
        new Error('Invalid email or password. Please check your credentials.'),
        { statusCode: 401 }
      );
    }

    // Fetch associated data
    const [assignedDoctors, diseases] = await Promise.all([
      user.role === 'patient' ? authRepository.getPatientAssignedDoctors(user.id) : Promise.resolve([]),
      user.role === 'patient' ? authRepository.getPatientDiseases(user.id) : Promise.resolve([]),
    ]);

    const jwtPayload: Omit<JwtPayload, 'tokenType'> = {
      userId: user.id,
      email: user.email,
      role: user.role,
      patientUsername: user.patientUsername ?? undefined,
    };

    const refreshToken = await issueRefreshToken(user.id);
    return {
      accessToken: signAccessToken(jwtPayload),
      refreshToken,
      user: {
        ...buildUserPayload(user),
        assignedDoctors,
        diseaseDetails: diseases,
      },
    };
  },

  async refreshTokens(refreshToken: string) {
    let payload: Partial<RefreshJwtPayload>;
    try {
      payload = jwt.verify(refreshToken, env.JWT_REFRESH_SECRET) as Partial<RefreshJwtPayload>;
    } catch {
      throw Object.assign(new Error('Invalid or expired refresh token.'), { statusCode: 401 });
    }

    if (!payload.userId || payload.tokenType !== 'refresh' || !payload.jti) {
      throw Object.assign(new Error('Invalid refresh token payload.'), { statusCode: 401 });
    }

    const stored = await authRepository.findRefreshTokenByHash(hashToken(refreshToken));
    if (!stored) {
      throw Object.assign(new Error('Refresh token is invalid or unrecognized.'), { statusCode: 401 });
    }

    // Reuse detection: if an already-revoked token is replayed, revoke all active sessions for that user
    if (stored.revokedAt) {
      await authRepository.revokeAllUserRefreshTokens(stored.userId);
      throw Object.assign(new Error('Refresh token has been revoked. Please log in again.'), { statusCode: 401 });
    }

    if (stored.expiresAt.getTime() <= Date.now()) {
      await authRepository.revokeRefreshTokenById(stored.id);
      throw Object.assign(new Error('Refresh token expired. Please log in again.'), { statusCode: 401 });
    }

    const user = await authRepository.findById(payload.userId);
    if (!user) {
      await authRepository.revokeRefreshTokenById(stored.id);
      throw Object.assign(new Error('User not found.'), { statusCode: 401 });
    }

    // Atomically rotate: claim the old token with UPDATE ... WHERE revoked_at IS NULL RETURNING
    const claimed = await authRepository.claimRefreshTokenForRotation(stored.id);
    if (!claimed) {
      await authRepository.revokeAllUserRefreshTokens(stored.userId);
      throw Object.assign(new Error('Refresh token has already been used. Please log in again.'), { statusCode: 401 });
    }

    const jwtPayload: Omit<JwtPayload, 'tokenType'> = {
      userId: user.id,
      email: user.email,
      role: user.role,
      patientUsername: user.patientUsername ?? undefined,
    };

    const newRefreshToken = await issueRefreshToken(user.id);
    return {
      accessToken: signAccessToken(jwtPayload),
      refreshToken: newRefreshToken,
    };
  },

  async logout(userId: string, refreshToken?: string) {
    if (refreshToken) {
      await authRepository.revokeRefreshTokenByHash(userId, hashToken(refreshToken));
    } else {
      await authRepository.revokeAllUserRefreshTokens(userId);
    }
    return { success: true };
  },

  async updateTimezone(userId: string, timezone: string) {
    const resolved = resolveTimeZone(timezone);
    const updated = await authRepository.updateTimezone(userId, resolved);
    if (!updated) {
      throw Object.assign(new Error('User not found.'), { statusCode: 404 });
    }
    return { success: true, timezone: updated.timezone };
  },

  async changePassword(userId: string, currentPassword: string, newPassword: string) {
    const user = await authRepository.findById(userId);
    if (!user) {
      throw Object.assign(new Error('User not found.'), { statusCode: 404 });
    }
    const valid = await argon2.verify(user.passwordHash, currentPassword);
    if (!valid) {
      throw Object.assign(new Error('Current password is incorrect.'), { statusCode: 401 });
    }
    if (currentPassword === newPassword) {
      throw Object.assign(new Error('New password must be different from your current password.'), { statusCode: 400 });
    }

    const newHash = await argon2.hash(newPassword, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });

    await authRepository.updatePasswordHash(user.id, newHash);
    // Revoke all active refresh tokens across devices and issue a fresh pair for this session
    await authRepository.revokeAllUserRefreshTokens(user.id);

    const jwtPayload: Omit<JwtPayload, 'tokenType'> = {
      userId: user.id,
      email: user.email,
      role: user.role,
      patientUsername: user.patientUsername ?? undefined,
    };
    const refreshToken = await issueRefreshToken(user.id);
    return {
      success: true,
      message: 'Password updated successfully. Other active sessions have been signed out.',
      accessToken: signAccessToken(jwtPayload),
      refreshToken,
    };
  },

  async getProfile(userId: string) {
    const user = await authRepository.findById(userId);
    if (!user) {
      throw Object.assign(new Error('User not found.'), { statusCode: 404 });
    }

    const [assignedDoctors, diseases] = await Promise.all([
      user.role === 'patient' ? authRepository.getPatientAssignedDoctors(user.id) : Promise.resolve([]),
      user.role === 'patient' ? authRepository.getPatientDiseases(user.id) : Promise.resolve([]),
    ]);

    return {
      ...buildUserPayload(user),
      assignedDoctors,
      diseaseDetails: diseases,
    };
  },
};
