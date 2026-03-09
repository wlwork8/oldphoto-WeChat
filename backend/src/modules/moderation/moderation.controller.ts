import { Body, Controller, Post } from "@nestjs/common";
import { CheckImageDto } from "./dto/check-image.dto";
import { ModerationService } from "./moderation.service";

@Controller("moderation")
export class ModerationController {
  constructor(private readonly moderationService: ModerationService) {}

  @Post("check")
  async check(@Body() dto: CheckImageDto): Promise<{
    allowed: boolean;
    reason?: string;
  }> {
    return this.moderationService.checkObjectKey(dto.inputKey);
  }
}
