import { Controller, Get } from "@nestjs/common";
import { Public } from "../../common/decorators/public.decorator";
import { PublicShareConfig, ShareService } from "./share.service";

@Controller("share")
export class ShareController {
  constructor(private readonly shareService: ShareService) {}

  @Public()
  @Get("config")
  getConfig(): PublicShareConfig {
    return this.shareService.getPublicShareConfig();
  }
}
