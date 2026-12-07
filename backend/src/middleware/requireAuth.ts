import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/db.js';
import { SESSION_COOKIE_NAME, getClearCookieOptions } from '../modules/auth/auth.service.js';

// Extend Express Request type via declaration merging so req.user and req.sessionId are typed globally
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        displayName: string;
      };
      sessionId?: string;
    }
  }
}

type SessionLookupResult =
  | { status: 'missing_or_malformed' }
  | { status: 'invalid' }
  | {
      status: 'valid';
      sessionId: string;
      user: { id: string; email: string; displayName: string };
    };

async function resolveSession(req: Request): Promise<SessionLookupResult> {
  const rawToken: unknown = req.cookies?.[SESSION_COOKIE_NAME];

  if (typeof rawToken !== 'string' || !/^[a-f0-9]{64}$/i.test(rawToken)) {
    return { status: 'missing_or_malformed' };
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

  const session = await prisma.session.findUnique({
    where: { tokenHash },
    select: {
      id: true,
      revokedAt: true,
      expiresAt: true,
      user: {
        select: {
          id: true,
          email: true,
          disabledAt: true,
          profile: {
            select: { displayName: true },
          },
        },
      },
    },
  });

  if (
    !session ||
    session.revokedAt !== null ||
    session.expiresAt <= new Date() ||
    session.user.disabledAt !== null
  ) {
    return { status: 'invalid' };
  }

  return {
    status: 'valid',
    sessionId: session.id,
    user: {
      id: session.user.id,
      email: session.user.email,
      displayName: session.user.profile?.displayName ?? '',
    },
  };
}

/**
 * requireAuth — Session authentication middleware.
 *
 * Reads the raw opaque session token from the HTTP-only `hackos_session` cookie,
 * hashes it with SHA-256, and verifies it against the Session table in PostgreSQL.
 *
 * Valid sessions must:
 *   - Exist in the database (not revoked, not expired)
 *   - Belong to an active (non-disabled) user
 *
 * On success: attaches safe user fields (id, email, displayName) to req.user and calls next().
 * On failure: clears the cookie and returns 401 UNAUTHENTICATED.
 * On DB error: propagates to the global error handler (NOT converted to 401).
 */
export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  let result: SessionLookupResult;
  try {
    result = await resolveSession(req);
  } catch (err) {
    // DB failure — propagate to global error handler; never convert to 401
    next(err);
    return;
  }

  if (result.status !== 'valid') {
    res.clearCookie(SESSION_COOKIE_NAME, getClearCookieOptions());
    res.status(401).json({
      error: { code: 'UNAUTHENTICATED', message: 'Authentication required.' },
    });
    return;
  }

  // Attach safe user info and sessionId to request — never attach raw token or tokenHash
  req.user = result.user;
  req.sessionId = result.sessionId;

  next();
}

/**
 * optionalAuth — Populates req.user and req.sessionId when a valid session cookie
 * is present, but proceeds anonymously without returning 401 when absent or invalid.
 * Propagates database errors to the global error handler.
 */
export async function optionalAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  let result: SessionLookupResult;
  try {
    result = await resolveSession(req);
  } catch (err) {
    next(err);
    return;
  }

  if (result.status === 'invalid') {
    res.clearCookie(SESSION_COOKIE_NAME, getClearCookieOptions());
  } else if (result.status === 'valid') {
    req.user = result.user;
    req.sessionId = result.sessionId;
  }

  next();
}
