import { Body, Controller, Get, Post } from "@nestjs/common";
import { CurrentUserId } from "../../common/decorators/current-user-id.decorator";
import { BindInviteDto } from "./dto/bind-invite.dto";
import { InviteService } from "./invite.service";

@Controller("invite")
export class InviteController {
  constructor(private readonly inviteService: InviteService) {}

  @Get("summary")
  async getSummary(@CurrentUserId() userId: string): Promise<{
    inviteCode: string;
    inviteCount: number;
    rewardPerInvite: number;
    rewardCredits: number;
  }> {
    return this.inviteService.getSummary(userId);
  }

  @Post("bind")
  async bindInviteCode(
    @CurrentUserId() userId: string,
    @Body() dto: BindInviteDto,
  ): Promise<{
    bound: boolean;
    alreadyBound: boolean;
    inviterUserId: string | null;
    rewardGranted: boolean;
  }> {
    return this.inviteService.bindInviteCode(userId, dto.inviteCode);
  }
}
