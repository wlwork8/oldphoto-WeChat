import { createHmac, timingSafeEqual } from "node:crypto";
import { Injectable, UnauthorizedException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

type TokenPayload = {
  sub: string;
  iat: number;
  exp: number;
  iss: string;
};

type VerifiedToken = {
  userId: string;
  iat: number;
  exp: number;
};

const JWT_HEADER = {
  alg: "HS256",
  typ: "JWT",
} as const;
const JWT_ISSUER = "old-photo-backend";
const DEFAULT_EXPIRES_IN_SEC = 7 * 24 * 60 * 60;
const MAX_CLOCK_SKEW_SEC = 60;
const DEFAULT_DEV_SECRET = "dev-insecure-auth-token-secret-change-me";

@Injectable()
export class AuthTokenService {
  constructor(private readonly config: ConfigService) {}

  issueToken(userId: string): string {
    const normalizedUserId = String(userId || "").trim();
    if (!normalizedUserId) {
      throw new UnauthorizedException("Invalid user id for token issue.");
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const payload: TokenPayload = {
      sub: normalizedUserId,
      iat: nowSec,
      exp: nowSec + this.getExpiresInSec(),
      iss: JWT_ISSUER,
    };
    const encodedHeader = this.base64urlEncodeJson(JWT_HEADER);
    const encodedPayload = this.base64urlEncodeJson(payload);
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const signature = this.sign(signingInput);
    return `${signingInput}.${signature}`;
  }

  verifyToken(token: string): VerifiedToken {
    const rawToken = String(token || "").trim();
    if (!rawToken) {
      throw new UnauthorizedException("Missing authorization token.");
    }

    const parts = rawToken.split(".");
    if (parts.length !== 3) {
      throw new UnauthorizedException("Invalid authorization token format.");
    }

    const [encodedHeader, encodedPayload, providedSignature] = parts;
    const signingInput = `${encodedHeader}.${encodedPayload}`;
    const expectedSignature = this.sign(signingInput);
    this.assertSignatureMatch(providedSignature, expectedSignature);

    const payload = this.decodePayload(encodedPayload);
    this.assertPayloadValid(payload);

    return {
      userId: payload.sub,
      iat: payload.iat,
      exp: payload.exp,
    };
  }

  private assertSignatureMatch(provided: string, expected: string): void {
    const providedBuffer = Buffer.from(provided, "utf8");
    const expectedBuffer = Buffer.from(expected, "utf8");
    if (
      providedBuffer.length !== expectedBuffer.length ||
      !timingSafeEqual(providedBuffer, expectedBuffer)
    ) {
      throw new UnauthorizedException("Invalid authorization token signature.");
    }
  }

  private decodePayload(encodedPayload: string): TokenPayload {
    try {
      const payloadText = Buffer.from(encodedPayload, "base64url").toString("utf8");
      const payload = JSON.parse(payloadText) as Partial<TokenPayload>;
      return {
        sub: String(payload.sub ?? "").trim(),
        iat: Number(payload.iat),
        exp: Number(payload.exp),
        iss: String(payload.iss ?? "").trim(),
      };
    } catch (_error) {
      throw new UnauthorizedException("Invalid authorization token payload.");
    }
  }

  private assertPayloadValid(payload: TokenPayload): void {
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload.sub) {
      throw new UnauthorizedException("Invalid authorization token user.");
    }
    if (payload.iss !== JWT_ISSUER) {
      throw new UnauthorizedException("Invalid authorization token issuer.");
    }
    if (!Number.isInteger(payload.iat) || payload.iat <= 0) {
      throw new UnauthorizedException("Invalid authorization token iat.");
    }
    if (!Number.isInteger(payload.exp) || payload.exp <= 0) {
      throw new UnauthorizedException("Invalid authorization token exp.");
    }
    if (payload.iat > nowSec + MAX_CLOCK_SKEW_SEC) {
      throw new UnauthorizedException("Authorization token issue time is invalid.");
    }
    if (nowSec >= payload.exp) {
      throw new UnauthorizedException("Authorization token has expired.");
    }
  }

  private sign(signingInput: string): string {
    return createHmac("sha256", this.getSecret())
      .update(signingInput)
      .digest("base64url");
  }

  private base64urlEncodeJson(value: unknown): string {
    return Buffer.from(JSON.stringify(value)).toString("base64url");
  }

  private getExpiresInSec(): number {
    const raw = Number(this.config.get<string>("AUTH_TOKEN_EXPIRES_IN_SEC"));
    if (!Number.isFinite(raw) || raw <= 0) {
      return DEFAULT_EXPIRES_IN_SEC;
    }
    return Math.floor(raw);
  }

  private getSecret(): string {
    const configured = this.config.get<string>("AUTH_TOKEN_SECRET")?.trim();
    if (configured) {
      return configured;
    }

    const nodeEnv = (this.config.get<string>("NODE_ENV") ?? "development")
      .trim()
      .toLowerCase();
    if (nodeEnv === "production" || nodeEnv === "staging") {
      throw new UnauthorizedException(
        "AUTH_TOKEN_SECRET is required in production/staging.",
      );
    }
    return DEFAULT_DEV_SECRET;
  }
}
