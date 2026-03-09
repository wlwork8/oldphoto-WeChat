import { Module } from "@nestjs/common";
import { CreditsModule } from "../credits/credits.module";
import { InviteModule } from "../invite/invite.module";
import { AuthController } from "./auth.controller";
import { AuthService } from "./auth.service";
import { AuthTokenService } from "./auth-token.service";

@Module({
  imports: [InviteModule, CreditsModule],
  controllers: [AuthController],
  providers: [AuthService, AuthTokenService],
  exports: [AuthService, AuthTokenService],
})
export class AuthModule {}
