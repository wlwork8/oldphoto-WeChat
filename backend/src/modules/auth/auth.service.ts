import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { CreditsService } from "../credits/credits.service";
import { InviteService } from "../invite/invite.service";
import { PrismaService } from "../prisma/prisma.service";
import { AuthTokenService } from "./auth-token.service";

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly allowDevMock: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly inviteService: InviteService,
    private readonly creditsService: CreditsService,
    private readonly authTokenService: AuthTokenService,
  ) {
    this.allowDevMock = this.readBooleanEnv("ALLOW_DEV_MOCK", false);
    this.assertMockSafetyOnBoot();
  }

  async loginWithWxCode(
    code?: string,
    legacyUserId?: string,
  ): Promise<{
    userId: string;
    openid: string;
    token: string;
    inviteCode: string;
  }> {
    const openid = await this.resolveOpenid(code);
    const user = await this.resolveUserByOpenid(openid, legacyUserId);
    if (user.isNewUser) {
      await this.grantFirstLoginCredits(user.id);
    }
    const inviteCode = await this.inviteService.getOrCreateInviteCode(user.id);

    return {
      userId: user.id,
      openid,
      token: this.authTokenService.issueToken(user.id),
      inviteCode,
    };
  }

  private async resolveOpenid(code?: string): Promise<string> {
    const appId =
      this.readConfig("WECHAT_MP_APP_ID") ??
      this.readConfig("WECHAT_PAY_APP_ID") ??
      this.readConfig("WECHATPAY_APPID");
    const appSecret =
      this.readConfig("WECHAT_MP_APP_SECRET") ??
      this.readConfig("WECHAT_APP_SECRET");
    const allowDevMock = this.allowDevMock;

    if (appId && appSecret && code) {
      const openid = await this.fetchOpenidByCode(appId, appSecret, code);
      if (openid) {
        return openid;
      }
    }

    if (!allowDevMock) {
      throw new BadRequestException("微信登录失败，请稍后重试。");
    }

    return code ? `wx_${code}` : `dev_${Date.now()}`;
  }

  private async resolveUserByOpenid(
    openid: string,
    legacyUserId?: string,
  ): Promise<{ id: string; isNewUser: boolean }> {
    const existed = await this.prisma.user.findUnique({
      where: { openid },
      select: { id: true, openid: true },
    });
    if (existed) {
      return { id: existed.id, isNewUser: false };
    }

    if (legacyUserId) {
      const legacyUser = await this.prisma.user.findUnique({
        where: { id: legacyUserId },
        select: { id: true, openid: true },
      });
      if (legacyUser) {
        const canBind =
          !legacyUser.openid || this.isPseudoOpenid(legacyUser.openid);
        if (canBind) {
          try {
            const updated = await this.prisma.user.update({
              where: { id: legacyUser.id },
              data: { openid },
              select: { id: true },
            });
            return { id: updated.id, isNewUser: false };
          } catch (error) {
            this.logger.warn(
              `Bind legacy user openid failed for user=${legacyUser.id}, fallback to openid lookup: ${this.getErrorMessage(
                error,
              )}`,
            );
            const current = await this.prisma.user.findUnique({
              where: { openid },
              select: { id: true },
            });
            if (current) {
              return { id: current.id, isNewUser: false };
            }
          }
        }
      }
    }

    const created = await this.prisma.user.create({
      data: { openid },
      select: { id: true },
    });
    return { id: created.id, isNewUser: true };
  }

  private async grantFirstLoginCredits(userId: string): Promise<void> {
    const credits = this.getFirstLoginCredits();
    if (credits < 1) {
      return;
    }

    await this.creditsService.addLedger(this.prisma, {
      userId,
      delta: credits,
      reason: "trial_credits",
      refType: "system",
      refId: "starter_pack_login",
    });
  }

  private getFirstLoginCredits(): number {
    const value = Number(this.config.get<string>("TRIAL_CREDITS") ?? 1);
    if (!Number.isFinite(value) || value < 1) {
      return 1;
    }
    return Math.floor(value);
  }

  private isPseudoOpenid(openid: string): boolean {
    return openid.startsWith("wx_") || openid.startsWith("dev_");
  }

  private async fetchOpenidByCode(
    appId: string,
    appSecret: string,
    code: string,
  ): Promise<string | null> {
    const endpoint =
      "https://api.weixin.qq.com/sns/jscode2session" +
      `?appid=${encodeURIComponent(appId)}` +
      `&secret=${encodeURIComponent(appSecret)}` +
      `&js_code=${encodeURIComponent(code)}` +
      "&grant_type=authorization_code";

    try {
      const response = await fetch(endpoint, {
        method: "GET",
        signal: AbortSignal.timeout(8_000),
      });
      const payload = (await response.json()) as {
        openid?: string;
        errcode?: number;
        errmsg?: string;
      };
      if (payload.openid) {
        return payload.openid;
      }

      this.logger.warn(
        `wx code2session failed: errcode=${payload.errcode ?? "unknown"}, errmsg=${payload.errmsg ?? "unknown"}`,
      );
      return null;
    } catch (error) {
      this.logger.warn(
        `wx code2session request failed: ${this.getErrorMessage(error)}`,
      );
      return null;
    }
  }

  private readBooleanEnv(name: string, fallback: boolean): boolean {
    const raw = this.readConfig(name);
    if (!raw) {
      return fallback;
    }
    return raw.toLowerCase() === "true";
  }

  private readConfig(name: string): string | undefined {
    const value = this.config.get<string>(name);
    if (!value) {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private assertMockSafetyOnBoot(): void {
    if (this.isProductionLikeEnv() && this.allowDevMock) {
      throw new Error(
        "Unsafe config: ALLOW_DEV_MOCK=true is not allowed in production/staging.",
      );
    }
  }

  private isProductionLikeEnv(): boolean {
    const env = (this.readConfig("NODE_ENV") ?? "development").toLowerCase();
    return env === "production" || env === "staging";
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }
}
