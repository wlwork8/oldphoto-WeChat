import { Body, Controller, Post } from "@nestjs/common";
import { Public } from "../../common/decorators/public.decorator";
import { WxLoginDto } from "./dto/wx-login.dto";
import { AuthService } from "./auth.service";

@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post("wx-login")
  async wxLogin(@Body() dto: WxLoginDto): Promise<{
    userId: string;
    openid: string;
    token: string;
    inviteCode: string;
  }> {
    return this.authService.loginWithWxCode(dto.code, dto.legacyUserId);
  }
}
