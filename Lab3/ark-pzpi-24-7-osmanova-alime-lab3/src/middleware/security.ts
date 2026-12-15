import { NextFunction, Request, Response } from "express";
import { HTTP_STATUS, SERVER_CONFIG } from "../config/constants";
import { AppError } from "./errorHandler";

/**
 * Sets standard HTTP security headers (Helmet-equivalent zero-dependency middleware).
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.removeHeader("X-Powered-By");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-XSS-Protection", "0");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  next();
}

/**
 * Sliding-window per-IP rate limiter for authentication endpoints (e.g., /auth/login).
 */
export function createLoginRateLimiter(
  maxRequests: number = SERVER_CONFIG.LOGIN_RATE_LIMIT_MAX,
  windowMs: number = SERVER_CONFIG.LOGIN_RATE_LIMIT_WINDOW_MS
) {
  const buckets = new Map<string, number[]>();

  return (req: Request, _res: Response, next: NextFunction): void => {
    const key = req.ip || req.socket.remoteAddress || "unknown";
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      next(new AppError(HTTP_STATUS.TOO_MANY_REQUESTS, "Too many login attempts; please try again later"));
      return;
    }

    recent.push(now);
    buckets.set(key, recent);
    next();
  };
}
