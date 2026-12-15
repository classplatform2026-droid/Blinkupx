import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.ts';
import { User, type IUser } from '../models/User.ts';
import { AppError } from '../utils/errors.ts';

export const AUTH_COOKIE_NAME = 'blinkupz_token';

export interface JwtPayload {
  sub: string;
  username: string;
  impersonatedBy?: string;
}

export interface AuthenticatedRequest extends Request {
  user?: IUser;
  userId?: string;
  impersonatedBy?: string;
}

export function signAuthToken(
  user: { _id: { toString(): string }; username: string },
  options?: { impersonatedBy?: string }
): string {
  const payload: JwtPayload = {
    sub: user._id.toString(),
    username: user.username,
    ...(options?.impersonatedBy ? { impersonatedBy: options.impersonatedBy } : {}),
  };
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

const PASSWORD_RESET_SECRET = `${env.jwtSecret}:password-reset`;

export function signPasswordResetToken(user: {
  _id: { toString(): string };
  phone: string;
}): string {
  return jwt.sign(
    { sub: user._id.toString(), phone: user.phone, purpose: 'password_reset' },
    PASSWORD_RESET_SECRET,
    { expiresIn: '10m' }
  );
}

export function verifyPasswordResetToken(token: string): {
  sub: string;
  phone: string;
} {
  const decoded = jwt.verify(token, PASSWORD_RESET_SECRET) as {
    sub?: string;
    phone?: string;
    purpose?: string;
  };
  if (!decoded?.sub || !decoded?.phone || decoded.purpose !== 'password_reset') {
    throw new AppError(
      'Password reset session is invalid or has expired. Please request a new code.',
      400,
      'RESET_TOKEN_INVALID'
    );
  }
  return { sub: decoded.sub, phone: decoded.phone };
}

function isHttpsRequest(req: Request): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0].trim().toLowerCase() === 'https';
  }
  return req.secure;
}

export function setAuthCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  res.cookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: secure ? 'none' : 'lax',
    secure,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

export function clearAuthCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: secure ? 'none' : 'lax',
    secure,
    path: '/',
  });
}

export function extractTokenFromRequest(req: Request): string | null {
  const cookieToken = req.cookies?.[AUTH_COOKIE_NAME];
  if (cookieToken && typeof cookieToken === 'string') {
    return cookieToken;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
) {
  try {
    const token = extractTokenFromRequest(req);
    if (!token) {
      throw new AppError('Authentication required.', 401, 'UNAUTHORIZED');
    }

    const decoded = jwt.verify(token, env.jwtSecret) as JwtPayload;
    const user = await User.findById(decoded.sub)
      .select('-passwordHash -virtualConfig.apiKey')
      .lean();

    if (!user || !user.isVerified) {
      throw new AppError('Account not found or not verified.', 401, 'UNAUTHORIZED');
    }

    req.user = user as unknown as IUser;
    req.userId = user._id.toString();
    if (decoded.impersonatedBy) {
      req.impersonatedBy = decoded.impersonatedBy;
    }
    next();
  } catch (err) {
    if (err instanceof AppError) {
      return next(err);
    }
    return next(new AppError('Invalid or expired session.', 401, 'UNAUTHORIZED'));
  }
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
) {
  try {
    const token = extractTokenFromRequest(req);
    if (!token) {
      return next();
    }
    const decoded = jwt.verify(token, env.jwtSecret) as JwtPayload;
    const user = await User.findById(decoded.sub)
      .select('-passwordHash -virtualConfig.apiKey')
      .lean();
    if (user && user.isVerified) {
      req.user = user as unknown as IUser;
      req.userId = user._id.toString();
    }
  } catch {
    // Ignore invalid/expired token for optional auth endpoints
  }
  next();
}

export function requireAdmin(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
) {
  if (!req.user || req.user.role !== 'admin') {
    return next(new AppError('Administrator access required.', 403, 'FORBIDDEN'));
  }
  return next();
}

