import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { withActorTransaction, withTransaction } from '../db/tx.js';
import {
  assertEmail,
  assertNonEmptyString,
  assertPassword,
  optionalString,
} from '../utils/validators.js';
import {
  badRequest,
  conflict,
  forbidden,
  serviceUnavailable,
  unauthorized,
} from '../utils/errors.js';

const BCRYPT_ROUNDS = 12;
// Precomputed valid bcrypt hash used to equalize timing when an email is unknown
const DUMMY_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8wJ8P7p5yY5jQxqQv8fL6c8y6xY6qK';

function parseDurationMs(expiresIn) {
  const s = String(expiresIn || '12h').trim().toLowerCase();
  const match = s.match(/^(\d+)([smhd])$/);
  if (!match) return 12 * 3600 * 1000;
  const n = Number(match[1]);
  const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]];
  return n * unit;
}

function sha256Hex(raw) {
  return crypto.createHash('sha256').update(String(raw)).digest('hex');
}

async function createSessionForUser(client, config, userId, meta = {}) {
  const ttlMs = parseDurationMs(config.jwtExpiresIn);
  const expiresAt = new Date(Date.now() + ttlMs);
  const { rows } = await client.query(
    `INSERT INTO public.auth_sessions (user_id, expires_at, user_agent, ip_address)
     VALUES ($1, $2, $3, $4)
     RETURNING id, expires_at`,
    [userId, expiresAt.toISOString(), optionalString(meta.userAgent, 300), optionalString(meta.ipAddress, 100)],
  );
  const session = rows[0];
  const token = jwt.sign({ sub: userId, jti: session.id }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: config.jwtExpiresIn,
  });
  return { sessionId: session.id, expiresAt: session.expires_at, token };
}

export async function signupUser(pool, config, payload, meta = {}) {
  if (!config.jwtSecret) {
    throw serviceUnavailable('Authentication signing secret is not configured.', 'AUTH_NOT_CONFIGURED');
  }
  const email = assertEmail(payload?.email);
  const password = assertPassword(payload?.password);
  const fullName = assertNonEmptyString(payload?.full_name ?? payload?.fullName ?? email.split('@')[0], 'Full name', 2, 120);
  const phone = optionalString(payload?.phone, 40);

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  return withTransaction(pool, async (client) => {
    const existing = await client.query('SELECT id FROM public.users WHERE lower(email) = $1 LIMIT 1', [email]);
    if (existing.rows.length > 0) {
      throw conflict('An account with this email already exists.', 'DUPLICATE_EMAIL');
    }

    const userRes = await client.query(
      `INSERT INTO public.users (email, password_hash, email_verified, raw_user_meta_data)
       VALUES ($1, $2, false, $3::jsonb)
       RETURNING id, email, created_at`,
      [email, passwordHash, JSON.stringify({ full_name: fullName })],
    );
    const user = userRes.rows[0];

    // on_public_user_created trigger creates profiles + user_roles (always 'Dispatcher').
    // Update phone/full_name cleanly on profiles; never allow client-supplied role assignment.
    const profRes = await client.query(
      `UPDATE public.profiles
       SET full_name = $2, phone = COALESCE($3, phone)
       WHERE id = $1
       RETURNING id, email, full_name, phone, avatar_url, notification_prefs, is_active`,
      [user.id, fullName, phone],
    );

    const roleRes = await client.query('SELECT role FROM public.user_roles WHERE user_id = $1 LIMIT 1', [user.id]);
    const role = roleRes.rows[0]?.role || 'Dispatcher';

    const session = await createSessionForUser(client, config, user.id, meta);

    return {
      user: { id: user.id, email: user.email },
      profile: profRes.rows[0],
      role,
      ...session,
    };
  });
}

export async function loginUser(pool, config, payload, meta = {}) {
  if (!config.jwtSecret) {
    throw serviceUnavailable('Authentication signing secret is not configured.', 'AUTH_NOT_CONFIGURED');
  }
  const email = assertEmail(payload?.email);
  const password = String(payload?.password ?? '');
  if (!password) {
    throw badRequest('Password is required.');
  }

  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `SELECT
         u.id, u.email, u.password_hash,
         p.full_name, p.phone, p.avatar_url, p.notification_prefs, p.is_active,
         ur.role
       FROM public.users u
       JOIN public.profiles p ON p.id = u.id
       JOIN public.user_roles ur ON ur.user_id = u.id
       WHERE lower(u.email) = $1
       LIMIT 1`,
      [email],
    );

    if (rows.length === 0) {
      await bcrypt.compare(password, DUMMY_HASH);
      throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    const row = rows[0];
    const valid = await bcrypt.compare(password, row.password_hash);
    if (!valid) {
      throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS');
    }

    if (!row.is_active) {
      throw forbidden('Your TransitOps account has been deactivated. Contact a Fleet Manager.', 'ACCOUNT_DEACTIVATED');
    }

    const session = await createSessionForUser(client, config, row.id, meta);

    return {
      user: { id: row.id, email: row.email },
      profile: {
        id: row.id,
        email: row.email,
        full_name: row.full_name,
        phone: row.phone,
        avatar_url: row.avatar_url,
        notification_prefs: row.notification_prefs,
        is_active: row.is_active,
      },
      role: row.role,
      ...session,
    };
  });
}

export async function logoutSession(pool, sessionId) {
  if (!sessionId) return;
  await pool.query(
    `UPDATE public.auth_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId],
  );
}

export async function changeUserPassword(pool, actorId, currentSessionId, payload) {
  const newPassword = assertPassword(payload?.new_password ?? payload?.password, 'New password');
  const currentPassword = payload?.current_password !== undefined ? String(payload.current_password) : null;

  return withActorTransaction(pool, actorId, async (client) => {
    const { rows } = await client.query('SELECT password_hash FROM public.users WHERE id = $1 FOR UPDATE', [actorId]);
    if (rows.length === 0) {
      throw unauthorized('User account not found.');
    }

    if (currentPassword !== null) {
      const ok = await bcrypt.compare(currentPassword, rows[0].password_hash);
      if (!ok) {
        throw unauthorized('Current password is incorrect.', 'INVALID_CURRENT_PASSWORD');
      }
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await client.query('UPDATE public.users SET password_hash = $2 WHERE id = $1', [actorId, newHash]);

    // Revoke any other sessions so stolen tokens cannot persist after a password change
    await client.query(
      `UPDATE public.auth_sessions
       SET revoked_at = now()
       WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
      [actorId, currentSessionId],
    );

    await client.query(`SELECT public.log_activity('PASSWORD_CHANGED', 'user', $1, 'User updated account password', '{}'::jsonb)`, [actorId]);
    return { updated: true };
  });
}

async function sendViaResend(config, toEmail, resetLink) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: config.emailFrom,
      to: [toEmail],
      subject: 'TransitOps Password Reset Request',
      text: `Use this link within 30 minutes to reset your TransitOps password: ${resetLink}`,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw serviceUnavailable('Email delivery provider failed to send password reset instructions.', 'EMAIL_SEND_FAILED');
  }
}

export async function requestPasswordReset(pool, config, payload, mailerHook = null) {
  const email = assertEmail(payload?.email);
  const emailConfigured = Boolean(mailerHook || (config.resendApiKey && config.emailFrom));

  if (!emailConfigured) {
    throw serviceUnavailable(
      'Password reset email delivery is not configured on this server. Contact a Fleet Manager to reset your credentials.',
      'EMAIL_DELIVERY_NOT_CONFIGURED',
    );
  }

  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `SELECT u.id, u.email, p.is_active
       FROM public.users u
       JOIN public.profiles p ON p.id = u.id
       WHERE lower(u.email) = $1
       LIMIT 1`,
      [email],
    );

    if (rows.length > 0 && rows[0].is_active) {
      const userId = rows[0].id;
      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = sha256Hex(rawToken);
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

      // Invalidate any prior unused reset tokens for this user
      await client.query(
        `UPDATE public.password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`,
        [userId],
      );

      await client.query(
        `INSERT INTO public.password_reset_tokens (user_id, token_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [userId, tokenHash, expiresAt.toISOString()],
      );

      const resetLink = `${config.passwordResetBaseUrl.replace(/\/+$/, '')}/#reset-token=${rawToken}`;
      if (mailerHook) {
        await mailerHook({ email: rows[0].email, resetLink, rawToken, expiresAt });
      } else {
        await sendViaResend(config, rows[0].email, resetLink);
      }
    }

    return {
      sent: true,
      message: 'If an active account matches that email, password reset instructions have been sent.',
    };
  });
}

export async function completePasswordReset(pool, payload) {
  const rawToken = assertNonEmptyString(payload?.token, 'Reset token', 16, 256);
  const newPassword = assertPassword(payload?.new_password ?? payload?.password, 'New password');
  const tokenHash = sha256Hex(rawToken);

  return withTransaction(pool, async (client) => {
    const { rows } = await client.query(
      `SELECT id, user_id, expires_at, used_at
       FROM public.password_reset_tokens
       WHERE token_hash = $1
       FOR UPDATE`,
      [tokenHash],
    );

    if (rows.length === 0) {
      throw badRequest('Invalid password reset token.', 'INVALID_RESET_TOKEN');
    }

    const tokenRow = rows[0];
    if (tokenRow.used_at) {
      throw badRequest('Password reset token has already been used.', 'RESET_TOKEN_USED');
    }
    if (new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      throw badRequest('Password reset token has expired.', 'RESET_TOKEN_EXPIRED');
    }

    const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
    await client.query('UPDATE public.users SET password_hash = $2 WHERE id = $1', [tokenRow.user_id, newHash]);
    await client.query('UPDATE public.password_reset_tokens SET used_at = now() WHERE id = $1', [tokenRow.id]);
    await client.query('UPDATE public.auth_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [
      tokenRow.user_id,
    ]);

    return { reset: true };
  });
}
