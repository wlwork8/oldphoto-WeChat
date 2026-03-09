import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import OSS from "ali-oss";

const MANAGED_KEY_PATTERN = /^[a-zA-Z0-9/_\-.]+$/;
const TASK_INPUT_PREFIXES = ["local/", "raw/"] as const;
const STORAGE_KEY_PREFIXES = ["local/", "raw/", "restored/"] as const;
const PATH_TRAVERSAL_SEGMENT_PATTERN = /(^|\/)\.{1,2}(\/|$)/;
const MAX_OBJECT_KEY_LENGTH = 256;

@Injectable()
export class StorageService {
  private ossClient?: OSS;

  constructor(private readonly config: ConfigService) {
    const region = this.config.get<string>("ALIYUN_OSS_REGION");
    const bucket = this.config.get<string>("ALIYUN_OSS_BUCKET");
    const accessKeyId = this.config.get<string>("ALIYUN_OSS_ACCESS_KEY_ID");
    const accessKeySecret = this.config.get<string>(
      "ALIYUN_OSS_ACCESS_KEY_SECRET",
    );

    if (region && bucket && accessKeyId && accessKeySecret) {
      this.ossClient = new OSS({
        region,
        bucket,
        accessKeyId,
        accessKeySecret,
      });
    }
  }

  getPublicBaseUrl(): string {
    return this.config.get<string>("PUBLIC_BASE_URL") ?? "http://localhost:3000";
  }

  getOssConfig(): {
    bucket?: string;
    endpoint?: string;
    accessKeyId?: string;
    accessKeySecret?: string;
  } {
    return {
      bucket: this.config.get<string>("ALIYUN_OSS_BUCKET"),
      endpoint: this.config.get<string>("ALIYUN_OSS_ENDPOINT"),
      accessKeyId: this.config.get<string>("ALIYUN_OSS_ACCESS_KEY_ID"),
      accessKeySecret: this.config.get<string>("ALIYUN_OSS_ACCESS_KEY_SECRET"),
    };
  }

  normalizeTaskInputKey(inputKey: string): string {
    return this.normalizeObjectKey(inputKey, TASK_INPUT_PREFIXES);
  }

  normalizeManagedObjectRef(objectRef: string): string {
    return this.normalizeObjectRefToKey(objectRef, STORAGE_KEY_PREFIXES);
  }

  async getReadableUrl(objectKey: string): Promise<string> {
    if (objectKey.startsWith("http://") || objectKey.startsWith("https://")) {
      return objectKey;
    }

    if (objectKey.startsWith("local/")) {
      return `${this.getPublicBaseUrl()}/uploads/${objectKey}`;
    }

    const cdnDomain = this.config.get<string>("ALIYUN_OSS_CDN_DOMAIN");
    if (cdnDomain) {
      return `https://${cdnDomain}/${objectKey}`;
    }

    if (this.ossClient) {
      return this.ossClient.signatureUrl(objectKey, { expires: 600 });
    }

    return `${this.getPublicBaseUrl()}/uploads/${objectKey}`;
  }

  async resolveTaskResultUrl(task: {
    outputUrl: string | null;
    outputKey: string | null;
  }): Promise<string | null> {
    if (task.outputUrl) {
      return task.outputUrl;
    }

    if (task.outputKey) {
      return this.getReadableUrl(task.outputKey);
    }

    return null;
  }

  async readObject(objectKey: string): Promise<{ buffer: Buffer; mimeType?: string }> {
    const normalizedKey = this.normalizeManagedObjectRef(objectKey);

    if (normalizedKey.startsWith("local/")) {
      const filePath = this.getLocalAbsolutePath(normalizedKey);
      const buffer = await readFile(filePath);
      return {
        buffer,
        mimeType: this.guessMimeTypeByPath(normalizedKey),
      };
    }

    if (this.ossClient) {
      const result = await this.ossClient.get(normalizedKey);
      const content = result.content;
      let buffer: Buffer;
      if (Buffer.isBuffer(content)) {
        buffer = content;
      } else if (typeof content === "string") {
        buffer = Buffer.from(content);
      } else if (content instanceof Readable) {
        buffer = await this.streamToBuffer(content);
      } else {
        throw new Error("Unsupported OSS response content type");
      }

      const responseHeaders = (result.res?.headers ?? {}) as Record<string, unknown>;
      return {
        buffer,
        mimeType: this.normalizeMimeType(
          typeof responseHeaders["content-type"] === "string"
            ? responseHeaders["content-type"]
            : undefined,
        ),
      };
    }

    const fallbackPath = this.getLocalAbsolutePath(normalizedKey);
    const buffer = await readFile(fallbackPath);
    return {
      buffer,
      mimeType: this.guessMimeTypeByPath(normalizedKey),
    };
  }

  async saveResultImage(
    data: Buffer,
    options?: { mimeType?: string; preferredExt?: string },
  ): Promise<{ key: string; url: string }> {
    const ext = this.pickExtension(options?.preferredExt, options?.mimeType);
    const dateSegment = new Date().toISOString().slice(0, 10);
    const ossObjectKey = `restored/${dateSegment}/${randomUUID()}.${ext}`;

    if (this.ossClient) {
      await this.ossClient.put(ossObjectKey, data, {
        headers: options?.mimeType
          ? {
              "Content-Type": options.mimeType,
            }
          : undefined,
      });
      return {
        key: ossObjectKey,
        url: await this.getReadableUrl(ossObjectKey),
      };
    }

    const localKey = `local/restored-${randomUUID()}.${ext}`;
    const filePath = this.getLocalAbsolutePath(localKey);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, data);
    return {
      key: localKey,
      url: await this.getReadableUrl(localKey),
    };
  }

  async deleteObject(objectRef: string): Promise<void> {
    let objectKey = "";
    try {
      objectKey = this.normalizeManagedObjectRef(objectRef);
    } catch (_error) {
      return;
    }

    if (objectKey.startsWith("local/")) {
      const localPath = this.getLocalAbsolutePath(objectKey);
      await this.safeUnlink(localPath);
      return;
    }

    if (this.ossClient) {
      await this.ossClient.delete(objectKey);
      return;
    }

    const fallbackPath = this.getLocalAbsolutePath(objectKey);
    await this.safeUnlink(fallbackPath);
  }

  private getLocalAbsolutePath(objectKey: string): string {
    const normalizedKey = this.normalizeObjectKey(objectKey, STORAGE_KEY_PREFIXES);
    const uploadsRoot = resolve(process.cwd(), "uploads");
    const localPath = resolve(uploadsRoot, normalizedKey);

    if (!this.isSubPath(uploadsRoot, localPath)) {
      throw new Error("Invalid local object path.");
    }

    return localPath;
  }

  private async safeUnlink(filePath: string): Promise<void> {
    try {
      await unlink(filePath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err && err.code === "ENOENT") {
        return;
      }
      throw error;
    }
  }

  private normalizeObjectRefToKey(
    objectRef: string,
    allowedPrefixes: readonly string[],
  ): string {
    const value = String(objectRef || "").trim();
    if (!value) {
      throw new Error("Object key is required.");
    }

    if (!value.startsWith("http://") && !value.startsWith("https://")) {
      return this.normalizeObjectKey(value, allowedPrefixes);
    }

    try {
      const parsed = new URL(value);
      if (!this.isManagedHost(parsed.hostname)) {
        throw new Error("Object URL host is not managed.");
      }

      const mediaKey = parsed.searchParams.get("key");
      if (mediaKey) {
        return this.normalizeObjectKey(mediaKey, allowedPrefixes);
      }

      const pathname = decodeURIComponent(parsed.pathname || "");
      const uploadsPrefix = "/uploads/";
      if (pathname.startsWith(uploadsPrefix)) {
        return this.normalizeObjectKey(
          pathname.slice(uploadsPrefix.length),
          allowedPrefixes,
        );
      }

      return this.normalizeObjectKey(pathname, allowedPrefixes);
    } catch (error) {
      if (error instanceof Error) {
        throw error;
      }
      throw new Error("Invalid object reference.");
    }
  }

  private normalizeObjectKey(rawKey: string, allowedPrefixes: readonly string[]): string {
    const trimmed = String(rawKey || "").trim();
    if (!trimmed) {
      throw new Error("Object key is required.");
    }

    let normalized = trimmed.replace(/^\/+/, "");
    if (normalized.toLowerCase().startsWith("uploads/")) {
      normalized = normalized.slice("uploads/".length);
    }
    normalized = normalized.replace(/^\/+/, "").replace(/\/{2,}/g, "/");

    if (
      !normalized ||
      normalized.length > MAX_OBJECT_KEY_LENGTH ||
      normalized.includes("\\") ||
      normalized.includes("\u0000") ||
      normalized.startsWith("http://") ||
      normalized.startsWith("https://") ||
      !MANAGED_KEY_PATTERN.test(normalized) ||
      PATH_TRAVERSAL_SEGMENT_PATTERN.test(normalized)
    ) {
      throw new Error("Invalid object key format.");
    }

    if (!allowedPrefixes.some((prefix) => normalized.startsWith(prefix))) {
      throw new Error("Object key prefix is not allowed.");
    }

    return normalized;
  }

  private isManagedHost(hostname: string): boolean {
    const currentHost = String(hostname || "").trim().toLowerCase();
    if (!currentHost) {
      return false;
    }

    const hosts = new Set<string>();
    const publicBaseUrl = this.config.get<string>("PUBLIC_BASE_URL");
    if (publicBaseUrl) {
      try {
        hosts.add(new URL(publicBaseUrl).hostname.toLowerCase());
      } catch (_error) {
        // ignore invalid config format
      }
    }

    const cdnDomain = this.config.get<string>("ALIYUN_OSS_CDN_DOMAIN");
    if (cdnDomain) {
      hosts.add(cdnDomain.trim().toLowerCase());
    }

    return hosts.has(currentHost);
  }

  private isSubPath(rootPath: string, targetPath: string): boolean {
    const normalizedRoot = rootPath.endsWith(sep) ? rootPath : `${rootPath}${sep}`;
    return targetPath === rootPath || targetPath.startsWith(normalizedRoot);
  }

  private normalizeMimeType(value?: string | null): string | undefined {
    if (!value) {
      return undefined;
    }
    return value.split(";")[0]?.trim().toLowerCase() || undefined;
  }

  private guessMimeTypeByPath(pathLike: string): string | undefined {
    const lowerPath = pathLike.toLowerCase();
    if (lowerPath.endsWith(".png")) {
      return "image/png";
    }
    if (lowerPath.endsWith(".webp")) {
      return "image/webp";
    }
    if (lowerPath.endsWith(".jpeg") || lowerPath.endsWith(".jpg")) {
      return "image/jpeg";
    }
    return undefined;
  }

  private pickExtension(preferredExt?: string, mimeType?: string): string {
    if (preferredExt) {
      return preferredExt.replace(/^\./, "").toLowerCase();
    }

    const normalized = this.normalizeMimeType(mimeType);
    if (normalized === "image/png") {
      return "png";
    }
    if (normalized === "image/webp") {
      return "webp";
    }
    return "jpg";
  }

  private async streamToBuffer(stream: Readable): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      } else {
        chunks.push(Buffer.from(chunk));
      }
    }
    return Buffer.concat(chunks);
  }
}
