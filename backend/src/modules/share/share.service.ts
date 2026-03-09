import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const DEFAULT_SHARE_TITLE = "老照片一键高清修复，去除划痕、污渍、噪点、模糊";
const DEFAULT_SHARE_IMAGE_URL = "/assets/images/share.png";
const DEFAULT_SHARE_PATH = "/pages/index/index";
const DEFAULT_OFFICIAL_PUBLISH_TITLE = "一键修复老照片，重拾珍贵记忆。";
const DEFAULT_OFFICIAL_PUBLISH_CONTENT = [
  "一键修复老照片，重拾珍贵记忆。",
  "点击下方蓝色入口即可一键修复老照片",
  "👇👇👇👇👇👇👇👇",
].join("\n");
const DEFAULT_OFFICIAL_PUBLISH_PATH = "pages/index/index";

type ShareImageCard = {
  imageUrl: string;
  title: string;
};

type ShareConfigFileShape = {
  defaultShareTitle?: unknown;
  defaultShareImageUrl?: unknown;
  sharePath?: unknown;
  shareImagePool?: unknown;
  officialPublishTitle?: unknown;
  officialPublishContent?: unknown;
  officialPublishContentPool?: unknown;
  officialPublishPath?: unknown;
};

export type PublicShareConfig = {
  defaultShareTitle: string;
  defaultShareImageUrl: string;
  sharePath: string;
  shareImagePool: ShareImageCard[];
  officialPublishTitle: string;
  officialPublishContent: string;
  officialPublishContentPool: string[];
  officialPublishPath: string;
};

@Injectable()
export class ShareService {
  constructor(private readonly configService: ConfigService) {}

  getPublicShareConfig(): PublicShareConfig {
    const raw = this.readConfigFile();
    const defaultShareTitle = this.normalizeText(
      raw.defaultShareTitle,
      DEFAULT_SHARE_TITLE,
    );
    const defaultShareImageUrl = this.normalizeImagePath(
      raw.defaultShareImageUrl,
      DEFAULT_SHARE_IMAGE_URL,
    );
    const sharePath = this.normalizeMiniProgramPath(
      raw.sharePath,
      DEFAULT_SHARE_PATH,
      true,
    );
    const shareImagePool = this.normalizeImagePool(
      raw.shareImagePool,
      defaultShareImageUrl,
    );
    const officialPublishTitle = this.normalizeText(
      raw.officialPublishTitle,
      DEFAULT_OFFICIAL_PUBLISH_TITLE,
    );
    const officialPublishContent = this.normalizeText(
      raw.officialPublishContent,
      DEFAULT_OFFICIAL_PUBLISH_CONTENT,
    );
    const officialPublishContentPool = this.normalizeTextPool(
      raw.officialPublishContentPool,
      officialPublishContent,
    );
    const officialPublishPath = this.normalizeMiniProgramPath(
      raw.officialPublishPath,
      DEFAULT_OFFICIAL_PUBLISH_PATH,
      false,
    );

    const config = {
      defaultShareTitle,
      defaultShareImageUrl,
      sharePath,
      shareImagePool,
      officialPublishTitle,
      officialPublishContent,
      officialPublishContentPool,
      officialPublishPath,
    };

    // eslint-disable-next-line no-console
    console.info("[share config payload]", {
      shareImagePoolSize: shareImagePool.length,
      officialPublishContentPoolSize: officialPublishContentPool.length,
      officialPublishTitle,
      officialPublishContent,
      officialPublishPath,
    });

    return config;
  }

  private readConfigFile(): ShareConfigFileShape {
    const filePath = this.resolveConfigFilePath();
    if (!existsSync(filePath)) {
      return {};
    }

    try {
      const content = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(content);
      if (!parsed || typeof parsed !== "object") {
        return {};
      }
      return parsed as ShareConfigFileShape;
    } catch (error) {
      // eslint-disable-next-line no-console
      console.warn("[share config] parse failed", {
        filePath,
        error,
      });
      return {};
    }
  }

  private resolveConfigFilePath(): string {
    const configuredPath = String(
      this.configService.get<string>("SHARE_CONFIG_FILE") || "",
    ).trim();
    if (configuredPath) {
      return resolve(process.cwd(), configuredPath);
    }
    return resolve(process.cwd(), "config/share-config.json");
  }

  private normalizeText(value: unknown, fallback: string): string {
    const normalized = String(value ?? "").trim();
    return normalized || fallback;
  }

  private normalizeImagePath(value: unknown, fallback: string): string {
    const normalized = String(value ?? "").trim();
    if (!normalized) {
      return fallback;
    }
    if (normalized.startsWith("/") || /^https?:\/\//i.test(normalized)) {
      return normalized;
    }
    return fallback;
  }

  private normalizeTextPool(value: unknown, fallbackText: string): string[] {
    const source = Array.isArray(value) ? value : [];
    const output: string[] = [];
    const seen = new Set<string>();

    for (const item of source) {
      const normalized = String(item ?? "").trim();
      if (!normalized || seen.has(normalized)) {
        continue;
      }
      seen.add(normalized);
      output.push(normalized);
    }

    if (output.length > 0) {
      return output;
    }

    return [fallbackText];
  }

  private normalizeMiniProgramPath(
    value: unknown,
    fallback: string,
    requireLeadingSlash: boolean,
  ): string {
    const normalized = String(value ?? "").trim();
    if (!normalized) {
      return fallback;
    }

    if (requireLeadingSlash) {
      if (normalized.startsWith("/pages/")) {
        return normalized;
      }
      return fallback;
    }

    if (normalized.startsWith("pages/")) {
      return normalized;
    }
    if (normalized.startsWith("/pages/")) {
      return normalized.slice(1);
    }
    return fallback;
  }

  private normalizeImagePool(
    value: unknown,
    fallbackImageUrl: string,
  ): ShareImageCard[] {
    const source = Array.isArray(value) ? value : [];
    const output: ShareImageCard[] = [];
    const seen = new Set<string>();

    for (const rawItem of source) {
      const normalized = this.normalizePoolItem(rawItem);
      if (!normalized) {
        continue;
      }
      const key = `${normalized.imageUrl}@@${normalized.title}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      output.push(normalized);
    }

    if (output.length > 0) {
      return output;
    }

    return [
      {
        imageUrl: fallbackImageUrl,
        title: "",
      },
    ];
  }

  private normalizePoolItem(value: unknown): ShareImageCard | null {
    if (typeof value === "string") {
      const imageUrl = this.normalizeImagePath(value, "");
      if (!imageUrl) {
        return null;
      }
      return {
        imageUrl,
        title: "",
      };
    }

    if (!value || typeof value !== "object") {
      return null;
    }

    const item = value as Record<string, unknown>;
    const imageUrl = this.normalizeImagePath(
      item.imageUrl ?? item.path ?? item.image,
      "",
    );
    if (!imageUrl) {
      return null;
    }

    return {
      imageUrl,
      title: String(item.title ?? "").trim(),
    };
  }
}
