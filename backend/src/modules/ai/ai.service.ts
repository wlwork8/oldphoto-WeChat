import { setTimeout as sleep } from "node:timers/promises";
import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { StorageService } from "../storage/storage.service";

export interface RestoreTaskInput {
  taskId: string;
  inputKey: string;
  inputUrl: string;
  mode: string;
}

export interface RestoreTaskResult {
  provider: string;
  providerJobId?: string;
  outputUrl?: string;
  outputKey?: string;
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly qwenRetryDelayMs = 1200;
  private readonly googleRetryDelayMs = 1200;
  private readonly allowDevMock: boolean;

  constructor(
    private readonly config: ConfigService,
    private readonly storageService: StorageService,
  ) {
    this.allowDevMock = this.readBooleanEnv("ALLOW_DEV_MOCK", false);
    this.assertAiSafetyOnBoot();
  }

  async restorePhoto(input: RestoreTaskInput): Promise<RestoreTaskResult> {
    const googleApiKey = this.readConfig("GOOGLE_GENAI_API_KEY");
    const googleModel = this.readConfig("GOOGLE_GENAI_MODEL");
    const qwenApiKey = this.readConfig("QWEN_IMAGE_EDIT_API_KEY");
    const qwenModel = this.readConfig("QWEN_IMAGE_EDIT_MODEL");

    if (googleApiKey) {
      this.logger.log(
        `Restore provider selected. taskId=${input.taskId} provider=google model=${
          googleModel || "gemini-3-pro-image-preview"
        }`,
      );
      try {
        return await this.restoreWithGoogleModel(
          input,
          googleApiKey,
          googleModel || "gemini-3-pro-image-preview",
        );
      } catch (googleErrorRaw) {
        const googleError =
          googleErrorRaw instanceof Error
            ? googleErrorRaw
            : new Error("unknown_google_error");
        if (!qwenApiKey) {
          throw googleError;
        }
        this.logger.warn(
          `Google restore failed, fallback to qwen. taskId=${input.taskId} error=${this.getErrorMessage(
            googleError,
          )}`,
        );
        try {
          this.logger.log(
            `Restore provider selected. taskId=${input.taskId} provider=qwen model=${
              qwenModel || "qwen-image-edit-plus"
            } reason=google_failed`,
          );
          return await this.restoreWithQwenImageEdit(
            input,
            qwenApiKey,
            qwenModel || "qwen-image-edit-plus",
          );
        } catch (qwenErrorRaw) {
          const qwenError =
            qwenErrorRaw instanceof Error
              ? qwenErrorRaw
              : new Error("unknown_qwen_error");
          this.logger.error(
            `Google and qwen restore both failed. taskId=${input.taskId} googleError=${this.getErrorMessage(
              googleError,
            )} qwenError=${this.getErrorMessage(qwenError)}`,
          );
          throw qwenError;
        }
      }
    }

    if (qwenApiKey) {
      this.logger.log(
        `Restore provider selected. taskId=${input.taskId} provider=qwen model=${
          qwenModel || "qwen-image-edit-plus"
        }`,
      );
      return this.restoreWithQwenImageEdit(
        input,
        qwenApiKey,
        qwenModel || "qwen-image-edit-plus",
      );
    }

    const endpoint = this.readConfig("RESTORE_PROVIDER_ENDPOINT");
    const apiKey = this.readConfig("RESTORE_PROVIDER_API_KEY");
    const timeoutMs = Number(
      this.readConfig("RESTORE_PROVIDER_TIMEOUT_MS") ?? 90_000,
    );

    if (!endpoint) {
      if (!this.allowDevMock || this.isProductionLikeEnv()) {
        throw new Error(
          "AI provider is not configured. Set GOOGLE_GENAI_API_KEY, QWEN_IMAGE_EDIT_API_KEY or RESTORE_PROVIDER_ENDPOINT.",
        );
      }

      this.logger.warn(
        `Restore provider selected. taskId=${input.taskId} provider=mock reason=provider_not_configured`,
      );

      await sleep(2_000);
      const source = await this.storageService.readObject(input.inputKey);
      const saved = await this.storageService.saveResultImage(
        source.buffer,
        { mimeType: source.mimeType ?? this.guessImageMimeTypeByPath(input.inputKey) },
      );
      return {
        provider: "mock",
        outputKey: saved.key,
        outputUrl: saved.url,
        providerJobId: `mock-${input.taskId}`,
      };
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        image_url: input.inputUrl,
        mode: input.mode,
        task_id: input.taskId,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Restore provider failed: ${response.status} ${errorText}`);
    }

    const payload = (await response.json()) as {
      job_id?: string;
      output_url?: string;
      output_key?: string;
    };

    const providerResult: RestoreTaskResult = {
      provider: "third-party",
      providerJobId: payload.job_id,
      outputUrl: payload.output_url,
      outputKey: payload.output_key,
    };
    this.logger.log(
      `Restore provider selected. taskId=${input.taskId} provider=third-party endpoint=${endpoint}`,
    );
    return providerResult;
  }

  private async restoreWithQwenImageEdit(
    input: RestoreTaskInput,
    apiKey: string,
    model: string,
  ): Promise<RestoreTaskResult> {
    const timeoutMs = Number(
      this.config.get<string>("QWEN_IMAGE_EDIT_TIMEOUT_MS") ?? 90_000,
    );
    const endpoint =
      this.readConfig("QWEN_IMAGE_EDIT_ENDPOINT") ||
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";

    const source = await this.storageService.readObject(input.inputKey);
    const sourceMimeType =
      source.mimeType ?? this.guessImageMimeTypeByPath(input.inputKey) ?? "image/jpeg";
    const prompt = this.buildRestorePrompt(input.mode);
    const imageDataUri = this.toDataUri(source.buffer, sourceMimeType);

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            input: {
              messages: [
                {
                  role: "user",
                  content: [{ image: imageDataUri }, { text: prompt }],
                },
              ],
            },
            parameters: {
              n: 1,
              watermark: false,
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const errorText = await response.text();
          const message = `Qwen image edit failed: ${response.status} ${errorText.slice(0, 500)}`;
          if (attempt === 0 && this.shouldRetryHttpStatus(response.status)) {
            await sleep(this.qwenRetryDelayMs);
            continue;
          }
          throw new Error(message);
        }

        const payload = (await response.json()) as QwenImageEditResponse;
        if (payload.code) {
          const message = `Qwen image edit error: ${payload.code} ${String(
            payload.message || "",
          ).slice(0, 500)}`.trim();
          if (attempt === 0 && this.shouldRetryQwenCode(payload.code)) {
            await sleep(this.qwenRetryDelayMs);
            continue;
          }
          throw new Error(message);
        }

        const outputImageUrl = this.findFirstQwenImageUrl(payload);
        if (!outputImageUrl) {
          throw new Error("Qwen image edit returned no image output.");
        }

        const outputResponse = await fetch(outputImageUrl, {
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!outputResponse.ok) {
          throw new Error(`Failed to download Qwen output: ${outputResponse.status}`);
        }

        const outputBuffer = Buffer.from(await outputResponse.arrayBuffer());
        const outputMimeType = this.normalizeContentType(
          outputResponse.headers.get("content-type") ?? undefined,
        );
        const saved = await this.storageService.saveResultImage(
          outputBuffer,
          { mimeType: outputMimeType },
        );

        return {
          provider: `qwen:${model}`,
          providerJobId: payload.request_id ?? payload.requestId,
          outputKey: saved.key,
          outputUrl: saved.url,
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error("unknown_qwen_error");
        const isAbortError =
          lastError.name === "AbortError" || lastError.message.includes("aborted");
        if (attempt === 0 && !isAbortError) {
          await sleep(this.qwenRetryDelayMs);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError ?? new Error("Qwen image edit failed after retry");
  }

  private async restoreWithGoogleModel(
    input: RestoreTaskInput,
    apiKey: string,
    model: string,
  ): Promise<RestoreTaskResult> {
    const timeoutMs = Number(
      this.config.get<string>("GOOGLE_GENAI_TIMEOUT_MS") ?? 90_000,
    );
    const source = await this.storageService.readObject(input.inputKey);
    const sourceMimeType =
      source.mimeType ?? this.guessImageMimeTypeByPath(input.inputKey);
    const prompt = this.buildRestorePrompt(input.mode);

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: prompt },
                  {
                    inline_data: {
                      mime_type: sourceMimeType ?? "image/jpeg",
                      data: source.buffer.toString("base64"),
                    },
                  },
                ],
              },
            ],
            generationConfig: {
              responseModalities: ["IMAGE", "TEXT"],
            },
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const errorText = await response.text();
          const message = `Google GenAI failed: ${response.status} ${errorText.slice(0, 500)}`;
          if (attempt === 0 && this.shouldRetryHttpStatus(response.status)) {
            await sleep(this.googleRetryDelayMs);
            continue;
          }
          throw new Error(message);
        }

        const payload = (await response.json()) as GoogleGenerateContentResponse;
        const imagePart = this.findFirstImagePart(payload);
        if (!imagePart?.data) {
          const textPart = this.findFirstTextPart(payload);
          throw new Error(
            `Google GenAI returned no image output.${
              textPart ? ` message: ${textPart.slice(0, 240)}` : ""
            }`,
          );
        }

        const outputBuffer = Buffer.from(imagePart.data, "base64");
        const saved = await this.storageService.saveResultImage(
          outputBuffer,
          { mimeType: imagePart.mimeType },
        );

        return {
          provider: `google:${model}`,
          providerJobId: payload.responseId ?? payload.modelVersion,
          outputKey: saved.key,
          outputUrl: saved.url,
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error("unknown_google_error");
        const isAbortError =
          lastError.name === "AbortError" || lastError.message.includes("aborted");
        if (attempt === 0 && !isAbortError) {
          await sleep(this.googleRetryDelayMs);
          continue;
        }
        throw lastError;
      }
    }

    throw lastError ?? new Error("Google GenAI failed after retry");
  }

  private shouldRetryHttpStatus(statusCode: number): boolean {
    return statusCode === 408 || statusCode === 429 || statusCode >= 500;
  }

  private shouldRetryQwenCode(codeRaw: string): boolean {
    const code = codeRaw.toLowerCase();
    return (
      code.includes("rate_limit") ||
      code.includes("throttl") ||
      code.includes("timeout") ||
      code.includes("internal") ||
      code.includes("unavailable")
    );
  }

  private findFirstQwenImageUrl(payload: QwenImageEditResponse): string | null {
    if (typeof payload.output?.image === "string" && payload.output.image.trim()) {
      return payload.output.image.trim();
    }

    const choices = payload.output?.choices;
    if (!Array.isArray(choices)) {
      return null;
    }

    for (const choice of choices) {
      const content = choice?.message?.content;
      if (!Array.isArray(content)) {
        continue;
      }

      for (const part of content) {
        if (typeof part.image === "string" && part.image.trim()) {
          return part.image.trim();
        }
      }
    }

    return null;
  }

  private toDataUri(buffer: Buffer, mimeType: string): string {
    return `data:${mimeType};base64,${buffer.toString("base64")}`;
  }

  private normalizeContentType(raw?: string): string | undefined {
    const value = String(raw || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    return value || undefined;
  }

  private assertAiSafetyOnBoot(): void {
    if (this.isProductionLikeEnv() && this.allowDevMock) {
      throw new Error(
        "Unsafe config: ALLOW_DEV_MOCK=true is not allowed in production/staging for AI fallback.",
      );
    }

    if (this.isProductionLikeEnv() && !this.hasConfiguredProvider()) {
      throw new Error(
        "AI provider is not configured for production/staging. Set GOOGLE_GENAI_API_KEY, QWEN_IMAGE_EDIT_API_KEY or RESTORE_PROVIDER_ENDPOINT.",
      );
    }
  }

  private hasConfiguredProvider(): boolean {
    const qwenApiKey = this.readConfig("QWEN_IMAGE_EDIT_API_KEY");
    const googleApiKey = this.readConfig("GOOGLE_GENAI_API_KEY");
    const restoreEndpoint = this.readConfig("RESTORE_PROVIDER_ENDPOINT");
    return Boolean(qwenApiKey || googleApiKey || restoreEndpoint);
  }

  private isProductionLikeEnv(): boolean {
    const env = (this.readConfig("NODE_ENV") ?? "development").toLowerCase();
    return env === "production" || env === "staging";
  }

  private readBooleanEnv(name: string, fallback: boolean): boolean {
    const raw = this.readConfig(name);
    if (!raw) {
      return fallback;
    }
    const normalized = raw.toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "yes";
  }

  private readConfig(name: string): string | undefined {
    const value = this.config.get<string>(name);
    if (!value) {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }

  private buildRestorePrompt(mode: string): string {
    const modePromptMap: Record<string, string> = {
      colorize_only:
        "Professional Black and White Photo Colorization Task: " +
        "1. Realistic Colorization: Add hyper-realistic, historically accurate, and naturally balanced colors to this black and white image. " +
        "2. Lifelike Skin Tones: Apply nuanced, natural human skin tones with subtle variations (e.g., slight blush, natural shadows). Strictly avoid uniform, plastic, gray, or overly orange skin. " +
        "3. Zero Color Bleeding: Ensure precise color boundaries. Colors from clothing or background (like green foliage or blue sky) must NOT bleed onto skin or adjacent objects. " +
        "4. Preservation of Light & Identity: Strictly maintain the original lighting, shadows, contrast, and facial identities. Do not alter any physical features or expressions. " +
        "5. Authentic Aesthetic: The final result should look like a high-quality vintage color photograph shot on authentic color film (e.g., Kodachrome style). Avoid overly saturated, HDR, or artificial 'AI-generated' aesthetics.",
      restore_only:
        "Restore this old photo by improving sharpness and removing blur/noise while preserving original identity, facial features, composition, and scene authenticity. Do not over-smooth skin.",
      scratch_only:
        "You are a strict, professional photo restorer. Execute this One-Click Restoration with the following absolute rules: " +
        "1. STRICT FIDELITY (CRITICAL): Never alter the original pose, body angle, object shapes, or composition. Do NOT hallucinate, invent, or add details (like eyes, faces, or text) that are not present in the original image. " +
        "2. CONDITIONAL FACE ENHANCEMENT: IF a face is clearly visible, restore its features and natural skin texture with high fidelity. IF the face is hidden, turned away, or completely lost due to extreme blur, DO NOT generate a fake face. Preserve its original obscured or blurred state. " +
        "3. SMART CLARITY & DE-BLURRING: Remove physical damage (scratches, stains). Reduce blur intelligently to recover underlying shapes and textures. Do not force extreme artificial sharpness where original data is completely missing; allow unrecoverable areas to remain naturally soft. " +
        "4. COLOR & LIGHTING: Restore faded colors to natural vibrancy and balance lighting, while strictly keeping the original atmosphere and structure intact. " +
        "Output a clean, realistic, and faithful restoration of the original.",
      restore_color_scratch:
        "You are an expert Old Photo Restorer. Your task is to perform a high-fidelity restoration of this vintage image. You must strictly obey the following 6 rules:" +
        "1. Repair: Eliminate all physical damage including scratches, tears, creases, and water stains." +
        "2. Holistic Texture & Object Reconstruction (CRITICAL): Do not just apply optical 'infinite focus'. You MUST intelligently reconstruct realistic generic textures (e.g., fabric weaves, wood grain, metallic surfaces) on blurry clothes and surrounding objects. You must aggressively enforce uniform sharpness across the entire image. It is unacceptable for the face to be high-definition while surrounding elements remain vague or soft. Resolve ambiguous blobs into solid, extremely sharp forms matching the facial clarity." +
        "3. Absolute Subject Fidelity (Micro-Level Lock): Restore faces with high fidelity. You MUST strictly lock the original facial geometry, pose, and emotional demeanor. CRITICAL FEATURE REPLICATION: Replicate the EXACT original state of the mouth, lips, and eyes. Whether the mouth is firmly closed, slightly ajar, or showing imperfect teeth, you must preserve that specific physical state. Do NOT force a 'standard' closed mouth if it is originally open, and do NOT force an open mouth if it is originally closed. Never 'beautify' or alter natural expressions. " +
        "4. Color & Light: Revitalize colors to natural, historically authentic tones. Ensure realistic lighting is consistent across the reconstructed foreground and background to avoid a 'cut-out pasted' look." +
        "5. ZERO HALLUCINATION (Redefined): Do NOT invent new distinct objects, legible text, or facial features (like new beards) not present in the original. HOWEVER, applying realistic textures to existing blurry shapes (as required in Rule 2) is REQUIRED and is NOT considered hallucination. " +
        "6. Spatial Cohesion: Ensure the distant background is logically sharpened and coherent. Eliminate abstract 'watercolor' blobs without stealing focus from the main subject." +
        "Output a photorealistic image that perfectly preserves the subject's original identity and serious demeanor.",
    };

    return (
      modePromptMap[mode] ??
      "Restore this old photo: remove visible damage, improve clarity, and keep realistic details while preserving identity and original composition."
    );
  }

  private findFirstImagePart(
    payload: GoogleGenerateContentResponse,
  ): { data: string; mimeType?: string } | null {
    if (!Array.isArray(payload.candidates)) {
      return null;
    }

    for (const candidate of payload.candidates) {
      const parts = candidate?.content?.parts;
      if (!Array.isArray(parts)) {
        continue;
      }

      for (const part of parts) {
        const inline = (part.inlineData ??
          part.inline_data) as
          | { data?: string; mimeType?: string; mime_type?: string }
          | undefined;
        if (inline?.data) {
          return {
            data: inline.data,
            mimeType: inline.mimeType ?? inline.mime_type,
          };
        }
      }
    }

    return null;
  }

  private findFirstTextPart(payload: GoogleGenerateContentResponse): string | null {
    if (!Array.isArray(payload.candidates)) {
      return null;
    }

    for (const candidate of payload.candidates) {
      const parts = candidate?.content?.parts;
      if (!Array.isArray(parts)) {
        continue;
      }

      for (const part of parts) {
        if (typeof part.text === "string" && part.text.trim()) {
          return part.text.trim();
        }
      }
    }

    return null;
  }

  private guessImageMimeTypeByPath(pathLike: string): string | undefined {
    const lowerPath = pathLike.toLowerCase();
    if (lowerPath.endsWith(".png")) {
      return "image/png";
    }
    if (lowerPath.endsWith(".webp")) {
      return "image/webp";
    }
    if (lowerPath.endsWith(".jpg") || lowerPath.endsWith(".jpeg")) {
      return "image/jpeg";
    }
    return undefined;
  }
}

interface GoogleGenerateContentResponse {
  responseId?: string;
  modelVersion?: string;
  candidates?: Array<{
    content?: {
      parts?: Array<{
        text?: string;
        inlineData?: {
          data?: string;
          mimeType?: string;
        };
        inline_data?: {
          data?: string;
          mime_type?: string;
          mimeType?: string;
        };
      }>;
    };
  }>;
}

interface QwenImageEditResponse {
  request_id?: string;
  requestId?: string;
  code?: string;
  message?: string;
  output?: {
    image?: string;
    choices?: Array<{
      message?: {
        content?: Array<{
          text?: string;
          image?: string;
        }>;
      };
    }>;
  };
}
