import type { NextFunction, Request, Response } from "express";

const DEFAULT_API_BODY_LIMIT = "1mb";
const DEFAULT_API_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_API_RATE_LIMIT_MAX = 120;

export type RawBodyRequest = Request & { rawBody?: Buffer };
type RateLimitEntry = { count: number; resetAt: number };

export function getDefaultApiBodyLimit(): string {
  return DEFAULT_API_BODY_LIMIT;
}

export function getDefaultApiRateLimitWindowMs(): number {
  return DEFAULT_API_RATE_LIMIT_WINDOW_MS;
}

export function getDefaultApiRateLimitMax(): number {
  return DEFAULT_API_RATE_LIMIT_MAX;
}

export function parsePort(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    return null;
  }

  return parsed;
}

export function parsePositiveInteger(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

export function parseBooleanEnv(
  value: string | undefined,
  fallback: boolean,
): boolean {
  if (!value) {
    return fallback;
  }

  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  return fallback;
}

export function parseBodyLimit(value: string | undefined): string {
  const normalized = String(value || "")
    .trim()
    .toLowerCase();
  if (!normalized) {
    return DEFAULT_API_BODY_LIMIT;
  }

  // Accept values like 512kb / 1mb / 2gb / 102400.
  if (/^\d+(?:b|kb|mb|gb)?$/i.test(normalized)) {
    return normalized;
  }

  return DEFAULT_API_BODY_LIMIT;
}

export function captureRawBody(
  req: RawBodyRequest,
  _res: Response,
  buf: Buffer,
): void {
  if (buf.length > 0) {
    req.rawBody = Buffer.from(buf);
  }
}

export function createSecurityHeadersMiddleware(isProductionLike: boolean) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Permissions-Policy",
      "camera=(), microphone=(), geolocation=(), payment=()",
    );
    if (isProductionLike) {
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=15552000; includeSubDomains",
      );
    }
    next();
  };
}

export function createIpRateLimitMiddleware(options: {
  windowMs: number;
  max: number;
  skip?: (req: Request) => boolean;
}) {
  const entries = new Map<string, RateLimitEntry>();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of entries.entries()) {
      if (entry.resetAt <= now) {
        entries.delete(key);
      }
    }
  }, Math.max(options.windowMs, 10_000));
  cleanupTimer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (options.skip?.(req)) {
      next();
      return;
    }

    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    const cacheKey = `${req.method}:${clientIp}`;
    let entry = entries.get(cacheKey);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      entries.set(cacheKey, entry);
    }

    entry.count += 1;

    const remaining = Math.max(options.max - entry.count, 0);
    res.setHeader("X-RateLimit-Limit", String(options.max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > options.max) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((entry.resetAt - now) / 1000),
      );
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({ message: "Too many requests. Please retry later." });
      return;
    }

    next();
  };
}
