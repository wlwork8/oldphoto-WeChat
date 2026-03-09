import { BadRequestException, Controller, Get, Query, Res } from "@nestjs/common";
import type { Response } from "express";
import { Public } from "../../common/decorators/public.decorator";
import { StorageService } from "./storage.service";

@Controller()
export class StoragePublicController {
  constructor(private readonly storageService: StorageService) {}

  @Public()
  @Get("public/media")
  async getMediaByKey(
    @Query("key") key: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Buffer> {
    const keyValue = String(key || "").trim();
    if (!keyValue) {
      throw new BadRequestException("Missing key.");
    }

    let normalizedKey = "";
    try {
      normalizedKey = this.storageService.normalizeManagedObjectRef(keyValue);
    } catch (_error) {
      throw new BadRequestException("Invalid key.");
    }

    const { buffer, mimeType } = await this.storageService.readObject(normalizedKey);
    res.setHeader("Cache-Control", "public, max-age=600");
    res.setHeader("Content-Type", mimeType || "application/octet-stream");
    return buffer;
  }
}
