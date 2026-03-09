import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile, unlink } from "node:fs/promises";
import { extname, join } from "node:path";
import {
  BadRequestException,
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { diskStorage } from "multer";
import { CurrentUserId } from "../../common/decorators/current-user-id.decorator";
import { UploadService } from "./upload.service";
import { StorageService } from "../storage/storage.service";

type SupportedImageFormat = "jpeg" | "png" | "webp";
type UploadFileMeta = Pick<Express.Multer.File, "originalname" | "mimetype">;

const EXT_TO_IMAGE_FORMAT: Record<string, SupportedImageFormat> = {
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".png": "png",
  ".webp": "webp",
};

const MIME_TO_IMAGE_FORMAT: Record<string, SupportedImageFormat> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

function getFormatByExtension(fileName: string): SupportedImageFormat | undefined {
  const ext = extname(fileName).toLowerCase();
  return EXT_TO_IMAGE_FORMAT[ext];
}

function getFormatByMimeType(rawMimeType?: string): SupportedImageFormat | undefined {
  const normalized = rawMimeType?.split(";")[0]?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return MIME_TO_IMAGE_FORMAT[normalized];
}

function validateUploadMeta(file: UploadFileMeta): string | null {
  const byExtension = getFormatByExtension(file.originalname);
  if (!byExtension) {
    return "Unsupported file extension. Only .jpg/.jpeg/.png/.webp are allowed.";
  }

  const byMimeType = getFormatByMimeType(file.mimetype);
  if (!byMimeType) {
    return "Unsupported file MIME type. Only image/jpeg, image/png, image/webp are allowed.";
  }

  if (byExtension !== byMimeType) {
    return "File extension and MIME type do not match.";
  }

  return null;
}

function detectImageFormatByMagic(buffer: Buffer): SupportedImageFormat | undefined {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "png";
  }

  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "jpeg";
  }

  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "webp";
  }

  return undefined;
}

@Controller("upload")
export class UploadController {
  constructor(
    private readonly uploadService: UploadService,
    private readonly storageService: StorageService,
  ) {}

  @Post("sts")
  createSts(@CurrentUserId() userId: string): ReturnType<
    UploadService["issueUploadPolicy"]
  > {
    return this.uploadService.issueUploadPolicy(userId);
  }

  @Post("direct")
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({
        destination: (_request, _file, callback) => {
          const destination = join(process.cwd(), "uploads", "local");
          mkdirSync(destination, { recursive: true });
          callback(null, destination);
        },
        filename: (_request, file, callback) => {
          callback(null, `${randomUUID()}${extname(file.originalname)}`);
        },
      }),
      fileFilter: (_request, file, callback) => {
        const validationError = validateUploadMeta(file);
        if (validationError) {
          callback(new BadRequestException(validationError), false);
          return;
        }
        callback(null, true);
      },
      limits: { fileSize: 10 * 1024 * 1024 },
    }),
  )
  async directUpload(
    @UploadedFile()
    file: Express.Multer.File,
  ): Promise<{ key: string; url: string }> {
    if (!file) {
      throw new BadRequestException("File is required.");
    }

    await this.assertUploadedFileIsTrustedImage(file);

    const key = `local/${file.filename}`;
    const url = await this.storageService.getReadableUrl(key);
    return { key, url };
  }

  private async assertUploadedFileIsTrustedImage(
    file: Express.Multer.File,
  ): Promise<void> {
    const extensionFormat = getFormatByExtension(file.originalname);
    const mimeFormat = getFormatByMimeType(file.mimetype);
    if (!extensionFormat || !mimeFormat || extensionFormat !== mimeFormat) {
      await this.safeDeleteFile(file.path);
      throw new BadRequestException("Invalid image metadata.");
    }

    let content: Buffer;
    try {
      content = await readFile(file.path);
    } catch {
      await this.safeDeleteFile(file.path);
      throw new BadRequestException("Uploaded file cannot be read.");
    }

    const magicFormat = detectImageFormatByMagic(content);
    if (!magicFormat || magicFormat !== extensionFormat || magicFormat !== mimeFormat) {
      await this.safeDeleteFile(file.path);
      throw new BadRequestException(
        "Invalid image content. File signature does not match jpg/png/webp.",
      );
    }
  }

  private async safeDeleteFile(filePath?: string): Promise<void> {
    if (!filePath) {
      return;
    }

    try {
      await unlink(filePath);
    } catch {
      // Ignore cleanup errors.
    }
  }
}
