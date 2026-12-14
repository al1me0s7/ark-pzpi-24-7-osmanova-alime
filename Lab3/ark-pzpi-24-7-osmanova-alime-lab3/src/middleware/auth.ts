import crypto from "crypto";
import { NextFunction, Request, Response } from "express";
import { DOMAIN_LIMITS, HTTP_STATUS, SERVER_CONFIG, UserRole } from "../config/constants";
import { AppError } from "./errorHandler";

export interface AuthTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthTokenPayload;
}

function getJwtSecret(): string {
  return process.env.JWT_SECRET ?? SERVER_CONFIG.DEFAULT_JWT_SECRET;
}

function base64UrlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(DOMAIN_LIMITS.PASSWORD_SALT_BYTES).toString("hex");
  const key = crypto
    .scryptSync(password, salt, DOMAIN_LIMITS.PASSWORD_KEY_LENGTH)
    .toString("hex");
  return `${salt}:${key}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) {
    return false;
  }
  const [salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, DOMAIN_LIMITS.PASSWORD_KEY_LENGTH);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) {
    return false;
  }
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Signs an HMAC-SHA256 JWT token with explicit expiration.
 */
export function signJwt(userId: string, email: string, role: UserRole): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const nowSec = Math.floor(Date.now() / 1000);
  const payload: AuthTokenPayload = {
    sub: userId,
    email,
    role,
    iat: nowSec,
    exp: nowSec + SERVER_CONFIG.JWT_TTL_SECONDS,
  };
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const signature = crypto
    .createHmac("sha256", getJwtSecret())
    .update(`${header}.${encodedPayload}`)
    .digest("base64url");
  return `${header}.${encodedPayload}.${signature}`;
}

/**
 * Verifies an HMAC-SHA256 JWT token and checks expiration.
 */
export function verifyJwt(token: string): AuthTokenPayload {
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new AppError(HTTP_STATUS.UNAUTHORIZED, "Malformed bearer token");
  }
  const [header, encodedPayload, signature] = parts;
  const expectedSig = crypto
    .createHmac("sha256", getJwtSecret())
    .update(`${header}.${encodedPayload}`)
    .digest("base64url");

  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new AppError(HTTP_STATUS.UNAUTHORIZED, "Invalid token signature");
  }

  const payload = JSON.parse(base64UrlDecode(encodedPayload)) as AuthTokenPayload;
  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp < nowSec) {
    throw new AppError(HTTP_STATUS.UNAUTHORIZED, "Token expired");
  }
  return payload;
}

export function requireAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    next(new AppError(HTTP_STATUS.UNAUTHORIZED, "Authorization bearer token required"));
    return;
  }
  try {
    req.user = verifyJwt(header.slice("Bearer ".length).trim());
    next();
  } catch (err) {
    next(err);
  }
}

export function requireRoles(...allowedRoles: UserRole[]) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(HTTP_STATUS.UNAUTHORIZED, "Authentication required"));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(new AppError(HTTP_STATUS.FORBIDDEN, "Insufficient role permissions"));
      return;
    }
    next();
  };
}
