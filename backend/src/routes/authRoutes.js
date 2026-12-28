import crypto from 'node:crypto';
import { Router } from 'express';
import {
  changeUserPassword,
  completePasswordReset,
  loginUser,
  logoutSession,
  requestPasswordReset,
  signupUser,
} from '../services/authService.js';

function issueAuthCookies(res, config, token, expiresAt) {
  const maxAge = Math.max(60000, new Date(expiresAt).getTime() - Date.now());
  const csrfToken = crypto.randomBytes(24).toString('hex');

  res.cookie(config.sessionCookieName, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
    maxAge,
  });

  res.cookie(config.csrfCookieName, csrfToken, {
    httpOnly: false,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
    maxAge,
  });

  return csrfToken;
}

function clearAuthCookies(res, config) {
  const opts = {
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    path: '/',
  };
  res.clearCookie(config.sessionCookieName, { ...opts, httpOnly: true });
  res.clearCookie(config.csrfCookieName, { ...opts, httpOnly: false });
}

export function createAuthRouter({
  config,
  pool,
  requireAuth,
  csrfGuard,
  authLimiter,
  resetLimiter,
  mailerHook = null,
}) {
  const router = Router();

  router.post('/signup', authLimiter, async (req, res, next) => {
    try {
      const result = await signupUser(pool, config, req.body, {
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      });
      const csrfToken = issueAuthCookies(res, config, result.token, result.expiresAt);
      res.status(201).json({
        ok: true,
        data: {
          user: result.user,
          profile: result.profile,
          role: result.role,
          expiresAt: result.expiresAt,
          csrfToken,
          token: result.token,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', authLimiter, async (req, res, next) => {
    try {
      const result = await loginUser(pool, config, req.body, {
        userAgent: req.headers['user-agent'],
        ipAddress: req.ip,
      });
      const csrfToken = issueAuthCookies(res, config, result.token, result.expiresAt);
      res.json({
        ok: true,
        data: {
          user: result.user,
          profile: result.profile,
          role: result.role,
          expiresAt: result.expiresAt,
          csrfToken,
          token: result.token,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/logout', requireAuth, csrfGuard, async (req, res, next) => {
    try {
      await logoutSession(pool, req.auth.sessionId);
      clearAuthCookies(res, config);
      res.json({ ok: true, data: { loggedOut: true } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({
      ok: true,
      data: {
        user: { id: req.auth.userId, email: req.auth.email },
        profile: req.auth.profile,
        role: req.auth.role,
      },
    });
  });

  router.post('/forgot-password', resetLimiter, async (req, res, next) => {
    try {
      const result = await requestPasswordReset(pool, config, req.body, mailerHook);
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/reset-password', resetLimiter, async (req, res, next) => {
    try {
      const result = await completePasswordReset(pool, req.body);
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/change-password', requireAuth, csrfGuard, async (req, res, next) => {
    try {
      const result = await changeUserPassword(pool, req.auth.userId, req.auth.sessionId, req.body);
      res.json({ ok: true, data: result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
