import ImageAuditClient, {
  ScanImageRequest,
  ScanImageResponse,
  ScanImageResponseBodyDataResultsSubResults,
} from "@alicloud/imageaudit20191230";
import { $OpenApiUtil } from "@alicloud/openapi-core";
import { RuntimeOptions } from "@darabonba/typescript";
import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { StorageService } from "../storage/storage.service";

const DEFAULT_SCENES = ["porn", "terrorism", "ad"];
const PASS_SUGGESTION = "pass";
const REVIEW_SUGGESTION = "review";
const BLOCK_SUGGESTION = "block";
const BLOCKED_REASON = "图片审核未通过，请更换图片后重试。";
const UNAVAILABLE_REASON = "图片审核服务暂时不可用，请稍后重试。";
const DEFAULT_AUDIT_MAX_ATTEMPTS = 3;
const DEFAULT_AUDIT_RETRY_DELAY_MS = 800;
const DEFAULT_GOOGLE_AUDIT_MAX_ATTEMPTS = 2;
const DEFAULT_GOOGLE_AUDIT_RETRY_DELAY_MS = 700;
const DEFAULT_GOOGLE_AUDIT_TIMEOUT_MS = 10000;
const GOOGLE_LIKELIHOOD_SCORE: Record<string, number> = {
  UNKNOWN: 0,
  VERY_UNLIKELY: 1,
  UNLIKELY: 2,
  POSSIBLE: 3,
  LIKELY: 4,
  VERY_LIKELY: 5,
};
const DEFAULT_GOOGLE_BLOCK_LEVEL = "LIKELY";

type ModerationResult = { allowed: boolean; reason?: string };
type ErrorWithMeta = Error & {
  code?: string;
  statusCode?: number;
  data?: unknown;
};
type GoogleSafeSearchAnnotation = {
  adult?: string;
  violence?: string;
  racy?: string;
};
type GoogleSafeSearchResponse = {
  responses?: Array<{
    safeSearchAnnotation?: GoogleSafeSearchAnnotation;
    error?: {
      message?: string;
    };
  }>;
};

@Injectable()
export class ModerationService {
  private readonly logger = new Logger(ModerationService.name);
  private readonly client?: ImageAuditClient;
  private readonly scenes: string[];
  private readonly runtimeOptions: RuntimeOptions;
  private readonly allowDevMock: boolean;
  private readonly maxAttempts: number;
  private readonly retryDelayMs: number;
  private readonly reviewAsBlock: boolean;
  private readonly debugReason: boolean;
  private readonly googleApiKey: string;
  private readonly googleMaxAttempts: number;
  private readonly googleRetryDelayMs: number;
  private readonly googleTimeoutMs: number;
  private readonly googleBlockScore: number;

  constructor(
    private readonly config: ConfigService,
    private readonly storageService: StorageService,
  ) {
    const timeoutMs = this.readNumberEnv("ALIYUN_IMAGEAUDIT_TIMEOUT_MS", 10000);
    this.allowDevMock = this.readBooleanEnv("ALLOW_DEV_MOCK", false);
    this.assertMockSafetyOnBoot();
    this.scenes = this.resolveScenes();
    this.maxAttempts = Math.max(
      1,
      this.readNumberEnv(
        "ALIYUN_IMAGEAUDIT_MAX_ATTEMPTS",
        DEFAULT_AUDIT_MAX_ATTEMPTS,
      ),
    );
    this.retryDelayMs = this.readNumberEnv(
      "ALIYUN_IMAGEAUDIT_RETRY_DELAY_MS",
      DEFAULT_AUDIT_RETRY_DELAY_MS,
    );
    this.reviewAsBlock = this.readBooleanEnv(
      "ALIYUN_IMAGEAUDIT_REVIEW_AS_BLOCK",
      false,
    );
    this.debugReason = this.readBooleanEnv("ALIYUN_IMAGEAUDIT_DEBUG_REASON", false);
    this.googleApiKey =
      this.config.get<string>("GOOGLE_IMAGEAUDIT_API_KEY")?.trim() || "";
    this.googleMaxAttempts = Math.max(
      1,
      this.readNumberEnv(
        "GOOGLE_IMAGEAUDIT_MAX_ATTEMPTS",
        DEFAULT_GOOGLE_AUDIT_MAX_ATTEMPTS,
      ),
    );
    this.googleRetryDelayMs = this.readNumberEnv(
      "GOOGLE_IMAGEAUDIT_RETRY_DELAY_MS",
      DEFAULT_GOOGLE_AUDIT_RETRY_DELAY_MS,
    );
    this.googleTimeoutMs = this.readNumberEnv(
      "GOOGLE_IMAGEAUDIT_TIMEOUT_MS",
      DEFAULT_GOOGLE_AUDIT_TIMEOUT_MS,
    );
    this.googleBlockScore = this.resolveGoogleBlockScore();
    this.runtimeOptions = new RuntimeOptions({
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });

    const accessKeyId =
      this.config.get<string>("ALIYUN_IMAGEAUDIT_ACCESS_KEY_ID")?.trim() ||
      this.config.get<string>("ALIYUN_OSS_ACCESS_KEY_ID")?.trim();
    const accessKeySecret =
      this.config.get<string>("ALIYUN_IMAGEAUDIT_ACCESS_KEY_SECRET")?.trim() ||
      this.config.get<string>("ALIYUN_OSS_ACCESS_KEY_SECRET")?.trim();
    const endpoint =
      this.config.get<string>("ALIYUN_IMAGEAUDIT_ENDPOINT")?.trim() ||
      "imageaudit.cn-shanghai.aliyuncs.com";
    const regionId =
      this.config.get<string>("ALIYUN_IMAGEAUDIT_REGION_ID")?.trim() ||
      "cn-shanghai";

    if (!accessKeyId || !accessKeySecret) {
      if (!this.allowDevMock) {
        this.logger.warn(
          "Aliyun ImageAudit credentials are missing and ALLOW_DEV_MOCK=false. Moderation will block by default.",
        );
      }
      return;
    }

    const clientConfig = new $OpenApiUtil.Config({
      accessKeyId,
      accessKeySecret,
      endpoint,
      regionId,
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
    });
    this.client = new ImageAuditClient(clientConfig);
  }

  async checkObjectKey(inputKey: string): Promise<ModerationResult> {
    const normalizedInputKey = this.normalizeInputKeyOrThrow(inputKey);

    if (!this.client) {
      const googleResult = await this.checkWithGoogleFallback(normalizedInputKey);
      if (googleResult) {
        this.logModerationDecision(
          normalizedInputKey,
          "google_fallback_without_aliyun_client",
          googleResult,
        );
        return googleResult;
      }
      if (this.allowDevMock) {
        const mockResult = this.checkWithKeywordFallback(normalizedInputKey);
        this.logModerationDecision(
          normalizedInputKey,
          "mock_keyword_without_aliyun_client",
          mockResult,
        );
        return mockResult;
      }
      const unavailableResult: ModerationResult = {
        allowed: false,
        reason: UNAVAILABLE_REASON,
      };
      this.logModerationDecision(
        normalizedInputKey,
        "unavailable_without_aliyun_client",
        unavailableResult,
      );
      return unavailableResult;
    }

    try {
      // Use URL mode to avoid SDK internal object-upload hop (viapi-customer-pop OSS),
      // which often has a fixed short timeout in some network paths.
      const imageUrl = await this.storageService.getReadableUrl(normalizedInputKey);
      for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
        try {
          const response = await this.client.scanImageWithOptions(
            new ScanImageRequest({
              scene: this.scenes,
              task: [
                {
                  dataId: randomUUID(),
                  imageURL: imageUrl,
                },
              ],
            }),
            this.runtimeOptions,
          );

          const blocked = this.pickBlockedSubResult(response);
          if (blocked) {
            this.logger.warn(
              `Image blocked. key=${normalizedInputKey} scene=${blocked.scene ?? "unknown"} label=${
                blocked.label ?? "unknown"
              } suggestion=${blocked.suggestion ?? "unknown"} rate=${
                blocked.rate ?? "unknown"
              } requestId=${response.body?.requestId ?? "unknown"}`,
            );
            const blockedResult: ModerationResult = {
              allowed: false,
              reason: this.buildAliyunBlockedReason(blocked),
            };
            this.logModerationDecision(
              normalizedInputKey,
              "aliyun",
              blockedResult,
            );
            return blockedResult;
          }

          if (attempt > 1) {
            this.logger.log(
              `Aliyun image moderation recovered after retry. key=${normalizedInputKey} attempt=${attempt}/${this.maxAttempts}`,
            );
          }
          const passedResult: ModerationResult = { allowed: true };
          this.logModerationDecision(normalizedInputKey, "aliyun", passedResult);
          return passedResult;
        } catch (error) {
          const details = this.extractErrorDetails(error);
          const retryable = this.isRetryableError(error);
          const canRetry = retryable && attempt < this.maxAttempts;
          this.logger.error(
            `Aliyun image moderation failed for ${normalizedInputKey}: ${details.message} attempt=${attempt}/${this.maxAttempts} retryable=${retryable}`,
          );

          if (canRetry) {
            const delay = this.retryDelayMs * attempt;
            await sleep(delay);
            continue;
          }

          throw error;
        }
      }

      const unavailableResult: ModerationResult = {
        allowed: false,
        reason: UNAVAILABLE_REASON,
      };
      this.logModerationDecision(
        normalizedInputKey,
        "aliyun_unavailable_after_retries",
        unavailableResult,
      );
      return unavailableResult;
    } catch (error) {
      const details = this.extractErrorDetails(error);
      this.logger.error(
        `Aliyun image moderation failed for ${normalizedInputKey} after retries: ${details.message}`,
      );
      const googleResult = await this.checkWithGoogleFallback(normalizedInputKey);
      if (googleResult) {
        this.logModerationDecision(
          normalizedInputKey,
          "google_fallback_after_aliyun_failure",
          googleResult,
        );
        return googleResult;
      }
      if (this.allowDevMock) {
        this.logger.warn(
          `ALLOW_DEV_MOCK=true, fallback to keyword moderation for ${normalizedInputKey}.`,
        );
        const mockResult = this.checkWithKeywordFallback(normalizedInputKey);
        this.logModerationDecision(
          normalizedInputKey,
          "mock_keyword_after_aliyun_failure",
          mockResult,
        );
        return mockResult;
      }
      const unavailableResult: ModerationResult = {
        allowed: false,
        reason: UNAVAILABLE_REASON,
      };
      this.logModerationDecision(
        normalizedInputKey,
        "unavailable_after_aliyun_failure",
        unavailableResult,
      );
      return unavailableResult;
    }
  }

  private logModerationDecision(
    inputKey: string,
    provider: string,
    result: ModerationResult,
  ): void {
    const outcome = result.allowed ? "allowed" : "blocked";
    const reasonText = result.reason
      ? ` reason=${this.compactForLog(result.reason, 180)}`
      : "";
    this.logger.log(
      `Image moderation decision. key=${inputKey} provider=${provider} outcome=${outcome}${reasonText}`,
    );
  }

  private compactForLog(text: string, maxLength: number): string {
    const normalized = String(text || "")
      .replace(/\s+/g, " ")
      .trim();
    if (normalized.length <= maxLength) {
      return normalized;
    }
    return `${normalized.slice(0, maxLength)}...`;
  }

  private pickBlockedSubResult(
    response: ScanImageResponse,
  ): ScanImageResponseBodyDataResultsSubResults | null {
    const subResults = response.body?.data?.results?.[0]?.subResults ?? [];
    const blocked = subResults
      .filter((item) =>
        this.shouldTreatAsBlockedSuggestion(
          this.normalizeSuggestion(item.suggestion),
        ),
      )
      .sort((a, b) => (b.rate ?? 0) - (a.rate ?? 0));

    return blocked[0] ?? null;
  }

  private normalizeSuggestion(value?: string): string {
    return (value ?? "").trim().toLowerCase();
  }

  private buildAliyunBlockedReason(
    blocked: ScanImageResponseBodyDataResultsSubResults,
  ): string {
    if (!this.debugReason) {
      return BLOCKED_REASON;
    }

    const scene = this.normalizeSuggestion(blocked.scene);
    const suggestion = this.normalizeSuggestion(blocked.suggestion);
    const rate =
      typeof blocked.rate === "number" && Number.isFinite(blocked.rate)
        ? String(blocked.rate)
        : "unknown";

    return `${BLOCKED_REASON} [provider=aliyun scene=${scene || "unknown"} suggestion=${
      suggestion || "unknown"
    } rate=${rate}]`;
  }

  private buildGoogleBlockedReason(annotation: GoogleSafeSearchAnnotation): string {
    if (!this.debugReason) {
      return BLOCKED_REASON;
    }

    const adult = String(annotation.adult || "UNKNOWN").trim().toUpperCase();
    const violence = String(annotation.violence || "UNKNOWN")
      .trim()
      .toUpperCase();
    const racy = String(annotation.racy || "UNKNOWN").trim().toUpperCase();

    return `${BLOCKED_REASON} [provider=google adult=${adult} violence=${violence} racy=${racy}]`;
  }

  private shouldTreatAsBlockedSuggestion(suggestion: string): boolean {
    if (!suggestion || suggestion === PASS_SUGGESTION) {
      return false;
    }
    if (suggestion === BLOCK_SUGGESTION) {
      return true;
    }
    if (suggestion === REVIEW_SUGGESTION) {
      return this.reviewAsBlock;
    }
    return false;
  }

  private resolveScenes(): string[] {
    const configured = this.config.get<string>("ALIYUN_IMAGEAUDIT_SCENES");
    if (!configured) {
      return DEFAULT_SCENES;
    }

    const parsed = configured
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

    return parsed.length > 0 ? parsed : DEFAULT_SCENES;
  }

  private readBooleanEnv(key: string, defaultValue: boolean): boolean {
    const raw = this.config.get<string>(key);
    if (!raw) {
      return defaultValue;
    }

    const normalized = raw.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(normalized)) {
      return true;
    }
    if (["0", "false", "no", "off"].includes(normalized)) {
      return false;
    }
    return defaultValue;
  }

  private readNumberEnv(key: string, defaultValue: number): number {
    const raw = Number(this.config.get<string>(key));
    if (!Number.isFinite(raw) || raw <= 0) {
      return defaultValue;
    }
    return Math.floor(raw);
  }

  private assertMockSafetyOnBoot(): void {
    if (this.isProductionLikeEnv() && this.allowDevMock) {
      throw new Error(
        "Unsafe config: ALLOW_DEV_MOCK=true is not allowed in production/staging.",
      );
    }
  }

  private isProductionLikeEnv(): boolean {
    const env = String(this.config.get<string>("NODE_ENV") || "development")
      .trim()
      .toLowerCase();
    return env === "production" || env === "staging";
  }

  private normalizeInputKeyOrThrow(inputKey: string): string {
    try {
      return this.storageService.normalizeTaskInputKey(inputKey);
    } catch (_error) {
      throw new BadRequestException(
        "Invalid inputKey. Please upload image again and retry.",
      );
    }
  }

  private checkWithKeywordFallback(inputKey: string): ModerationResult {
    const lower = inputKey.toLowerCase();
    const blockedWords = ["porn", "violence", "terror"];
    const hit = blockedWords.find((word) => lower.includes(word));

    if (hit) {
      return {
        allowed: false,
        reason: BLOCKED_REASON,
      };
    }

    return { allowed: true };
  }

  private async checkWithGoogleFallback(
    inputKey: string,
  ): Promise<ModerationResult | null> {
    if (!this.googleApiKey) {
      return null;
    }

    try {
      const { buffer } = await this.storageService.readObject(inputKey);
      const endpoint = `https://vision.googleapis.com/v1/images:annotate?key=${encodeURIComponent(
        this.googleApiKey,
      )}`;

      for (let attempt = 1; attempt <= this.googleMaxAttempts; attempt += 1) {
        try {
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              requests: [
                {
                  image: {
                    content: buffer.toString("base64"),
                  },
                  features: [
                    {
                      type: "SAFE_SEARCH_DETECTION",
                    },
                  ],
                },
              ],
            }),
            signal: AbortSignal.timeout(this.googleTimeoutMs),
          });

          if (!response.ok) {
            const body = await response.text();
            const error = new Error(
              `Google SafeSearch failed: ${response.status} ${body.slice(0, 500)}`,
            ) as ErrorWithMeta;
            error.statusCode = response.status;
            error.code = `HTTP_${response.status}`;
            throw error;
          }

          const payload = (await response.json()) as GoogleSafeSearchResponse;
          const result = payload.responses?.[0];
          if (result?.error?.message) {
            const error = new Error(
              `Google SafeSearch response error: ${result.error.message}`,
            ) as ErrorWithMeta;
            error.code = "GOOGLE_SAFESEARCH_RESPONSE_ERROR";
            throw error;
          }

          const annotation = result?.safeSearchAnnotation;
          if (!annotation) {
            const error = new Error("Google SafeSearch returned empty annotation") as ErrorWithMeta;
            error.code = "GOOGLE_SAFESEARCH_EMPTY";
            throw error;
          }

          if (this.isGoogleBlocked(annotation)) {
            this.logger.warn(
              `Google image moderation blocked. key=${inputKey} adult=${annotation.adult ?? "UNKNOWN"} violence=${
                annotation.violence ?? "UNKNOWN"
              } racy=${annotation.racy ?? "UNKNOWN"}`,
            );
            return {
              allowed: false,
              reason: this.buildGoogleBlockedReason(annotation),
            };
          }

          if (attempt > 1) {
            this.logger.log(
              `Google image moderation recovered after retry. key=${inputKey} attempt=${attempt}/${this.googleMaxAttempts}`,
            );
          }
          this.logger.warn(
            `Aliyun moderation unavailable, Google moderation accepted this image. key=${inputKey}`,
          );
          return { allowed: true };
        } catch (error) {
          const details = this.extractErrorDetails(error);
          const retryable = this.isRetryableError(error);
          const canRetry = retryable && attempt < this.googleMaxAttempts;
          this.logger.warn(
            `Google image moderation failed for ${inputKey}: ${details.message} attempt=${attempt}/${this.googleMaxAttempts} retryable=${retryable}`,
          );

          if (canRetry) {
            const delay = this.googleRetryDelayMs * attempt;
            await sleep(delay);
            continue;
          }

          throw error;
        }
      }

      return null;
    } catch (error) {
      const details = this.extractErrorDetails(error);
      this.logger.error(
        `Google image moderation fallback failed for ${inputKey}: ${details.message}`,
      );
      return null;
    }
  }

  private isGoogleBlocked(annotation: GoogleSafeSearchAnnotation): boolean {
    const adultScore = this.getGoogleLikelihoodScore(annotation.adult);
    const violenceScore = this.getGoogleLikelihoodScore(annotation.violence);
    const racyScore = this.getGoogleLikelihoodScore(annotation.racy);

    return (
      adultScore >= this.googleBlockScore ||
      violenceScore >= this.googleBlockScore ||
      racyScore >= this.googleBlockScore
    );
  }

  private getGoogleLikelihoodScore(value?: string): number {
    const normalized = String(value || "UNKNOWN").trim().toUpperCase();
    return GOOGLE_LIKELIHOOD_SCORE[normalized] ?? 0;
  }

  private resolveGoogleBlockScore(): number {
    const configured = String(
      this.config.get<string>("GOOGLE_IMAGEAUDIT_BLOCK_LEVEL") ||
        DEFAULT_GOOGLE_BLOCK_LEVEL,
    )
      .trim()
      .toUpperCase();

    return (
      GOOGLE_LIKELIHOOD_SCORE[configured] ??
      GOOGLE_LIKELIHOOD_SCORE[DEFAULT_GOOGLE_BLOCK_LEVEL]
    );
  }

  private extractErrorDetails(error: unknown): { message: string } {
    if (error instanceof Error) {
      const maybeAny = error as ErrorWithMeta;
      const codeText = maybeAny.code ? ` code=${maybeAny.code}` : "";
      const statusText =
        maybeAny.statusCode === undefined ? "" : ` status=${maybeAny.statusCode}`;
      const dataText =
        maybeAny.data === undefined ? "" : ` data=${JSON.stringify(maybeAny.data)}`;

      return {
        message: `${error.message}${codeText}${statusText}${dataText}`,
      };
    }

    return { message: String(error) };
  }

  private isRetryableError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    const maybeAny = error as ErrorWithMeta;

    const statusCode = Number(maybeAny.statusCode);
    if (
      Number.isFinite(statusCode) &&
      (statusCode === 408 || statusCode === 429 || statusCode >= 500)
    ) {
      return true;
    }

    const code = String(maybeAny.code || "").toLowerCase();
    if (
      code.includes("timeout") ||
      code.includes("throttl") ||
      code.includes("serviceunavailable") ||
      code.includes("internalerror") ||
      code.includes("econnreset") ||
      code.includes("etimedout")
    ) {
      return true;
    }

    const message = String(error.message || "").toLowerCase();
    return (
      message.includes("timeout") ||
      message.includes("network") ||
      message.includes("temporarily") ||
      message.includes("connection reset") ||
      message.includes("socket hang up")
    );
  }
}
