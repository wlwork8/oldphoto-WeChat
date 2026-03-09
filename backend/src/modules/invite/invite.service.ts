import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Prisma, TaskStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

const INVITE_CODE_PREFIX = "SIYI";
const INVITE_CODE_SUFFIX_LENGTH = 8;
const INVITE_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVITE_CODE_MAX_ATTEMPTS = 12;
const INVITE_LEDGER_REF_TYPE = "invite_binding_reward";
const DEFAULT_INVITE_REWARD_MODE = "on_first_success";

type InviteRewardMode = "on_first_success" | "on_bind";

type DbLike = PrismaService | Prisma.TransactionClient;

@Injectable()
export class InviteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async getSummary(userId: string): Promise<{
    inviteCode: string;
    inviteCount: number;
    rewardPerInvite: number;
    rewardCredits: number;
  }> {
    await this.ensureUser(userId, this.prisma);
    const [codeRecord, rewardedAggregate] = await Promise.all([
      this.ensureInviteCode(userId, this.prisma),
      this.prisma.inviteBinding.aggregate({
        _count: { id: true },
        _sum: { rewardCredits: true },
        where: {
          inviterUserId: userId,
          rewardedAt: { not: null },
        },
      }),
    ]);

    return {
      inviteCode: codeRecord.code,
      inviteCount: rewardedAggregate._count.id ?? 0,
      rewardPerInvite: this.getRewardPerInvite(),
      rewardCredits: rewardedAggregate._sum.rewardCredits ?? 0,
    };
  }

  async getOrCreateInviteCode(userId: string): Promise<string> {
    await this.ensureUser(userId, this.prisma);
    const codeRecord = await this.ensureInviteCode(userId, this.prisma);
    return codeRecord.code;
  }

  async bindInviteCode(
    userId: string,
    rawInviteCode: string,
  ): Promise<{
    bound: boolean;
    alreadyBound: boolean;
    inviterUserId: string | null;
    rewardGranted: boolean;
  }> {
    const inviteCode = this.normalizeInviteCode(rawInviteCode);
    const rewardMode = this.getInviteRewardMode();
    const shouldRewardOnBind = rewardMode === "on_bind";
    const rewardCredits = this.getRewardPerInvite();
    this.assertInviteCodeFormat(inviteCode);
    await this.ensureUser(userId, this.prisma);

    return this.prisma.$transaction(async (tx) => {
      const existingBinding = await tx.inviteBinding.findUnique({
        where: { inviteeUserId: userId },
        select: {
          inviterUserId: true,
          rewardedAt: true,
        },
      });
      if (existingBinding) {
        return {
          bound: true,
          alreadyBound: true,
          inviterUserId: existingBinding.inviterUserId,
          rewardGranted: Boolean(existingBinding.rewardedAt),
        };
      }

      const inviteCodeRecord = await tx.inviteCode.findUnique({
        where: { code: inviteCode },
        select: {
          id: true,
          userId: true,
        },
      });
      if (!inviteCodeRecord) {
        throw new BadRequestException("邀请码无效。");
      }

      if (inviteCodeRecord.userId === userId) {
        throw new BadRequestException("不能填写自己的邀请码。");
      }

      const succeededTaskCount = await tx.photoTask.count({
        where: {
          userId,
          status: TaskStatus.succeeded,
        },
      });
      if (succeededTaskCount > 0) {
        throw new BadRequestException("你已完成过修复任务，无法绑定邀请码。");
      }

      let createdBinding:
        | {
            id: number;
            inviterUserId: string;
            rewardedAt: Date | null;
          }
        | null = null;

      try {
        createdBinding = await tx.inviteBinding.create({
          data: {
            inviterUserId: inviteCodeRecord.userId,
            inviteeUserId: userId,
            inviteCodeId: inviteCodeRecord.id,
            ...(shouldRewardOnBind
              ? {
                  rewardedAt: new Date(),
                  rewardCredits,
                }
              : {}),
          },
          select: {
            id: true,
            inviterUserId: true,
            rewardedAt: true,
          },
        });
      } catch (error) {
        if (!this.isUniqueConstraintError(error)) {
          throw error;
        }

        const racedBinding = await tx.inviteBinding.findUnique({
          where: { inviteeUserId: userId },
          select: {
            inviterUserId: true,
            rewardedAt: true,
          },
        });
        if (!racedBinding) {
          throw error;
        }

        return {
          bound: true,
          alreadyBound: true,
          inviterUserId: racedBinding.inviterUserId,
          rewardGranted: Boolean(racedBinding.rewardedAt),
        };
      }

      if (shouldRewardOnBind && createdBinding) {
        await this.ensureInviteRewardLedger(
          tx,
          createdBinding.inviterUserId,
          String(createdBinding.id),
          rewardCredits,
        );
      }

      return {
        bound: true,
        alreadyBound: false,
        inviterUserId: inviteCodeRecord.userId,
        rewardGranted: Boolean(createdBinding?.rewardedAt),
      };
    });
  }

  async grantRewardForSucceededInviteeTask(
    db: Prisma.TransactionClient,
    inviteeUserId: string,
    taskId: string,
  ): Promise<{
    granted: boolean;
    inviterUserId: string | null;
    rewardCredits: number;
  }> {
    const binding = await db.inviteBinding.findUnique({
      where: { inviteeUserId },
      select: {
        id: true,
        inviterUserId: true,
        rewardedAt: true,
      },
    });
    if (!binding || binding.rewardedAt) {
      return {
        granted: false,
        inviterUserId: null,
        rewardCredits: 0,
      };
    }

    const rewardCredits = this.getRewardPerInvite();
    const rewardRefId = String(binding.id);
    const updated = await db.inviteBinding.updateMany({
      where: {
        id: binding.id,
        rewardedAt: null,
      },
      data: {
        rewardedAt: new Date(),
        rewardedTaskId: taskId,
        rewardCredits,
      },
    });
    if (updated.count < 1) {
      return {
        granted: false,
        inviterUserId: null,
        rewardCredits: 0,
      };
    }

    await this.ensureInviteRewardLedger(
      db,
      binding.inviterUserId,
      rewardRefId,
      rewardCredits,
    );

    return {
      granted: true,
      inviterUserId: binding.inviterUserId,
      rewardCredits,
    };
  }

  private async ensureUser(userId: string, db: DbLike): Promise<void> {
    await db.user.upsert({
      where: { id: userId },
      update: {},
      create: { id: userId },
    });
  }

  private async ensureInviteCode(
    userId: string,
    db: DbLike,
  ): Promise<{ id: number; userId: string; code: string }> {
    const existing = await db.inviteCode.findUnique({
      where: { userId },
      select: {
        id: true,
        userId: true,
        code: true,
      },
    });
    if (existing) {
      return existing;
    }

    for (let attempt = 0; attempt < INVITE_CODE_MAX_ATTEMPTS; attempt += 1) {
      const code = this.generateInviteCode();
      try {
        return await db.inviteCode.create({
          data: {
            userId,
            code,
          },
          select: {
            id: true,
            userId: true,
            code: true,
          },
        });
      } catch (error) {
        if (!this.isUniqueConstraintError(error)) {
          throw error;
        }

        const racedExisting = await db.inviteCode.findUnique({
          where: { userId },
          select: {
            id: true,
            userId: true,
            code: true,
          },
        });
        if (racedExisting) {
          return racedExisting;
        }
      }
    }

    throw new InternalServerErrorException("Failed to allocate invite code.");
  }

  private normalizeInviteCode(rawInviteCode: string): string {
    return String(rawInviteCode || "")
      .trim()
      .toUpperCase();
  }

  private assertInviteCodeFormat(inviteCode: string): void {
    if (!/^SIYI[A-Z0-9]{4,16}$/.test(inviteCode)) {
      throw new BadRequestException("邀请码格式不正确。");
    }
  }

  private generateInviteCode(): string {
    const random = randomBytes(INVITE_CODE_SUFFIX_LENGTH);
    let suffix = "";
    for (const byte of random) {
      suffix += INVITE_CODE_ALPHABET[byte % INVITE_CODE_ALPHABET.length];
    }
    return `${INVITE_CODE_PREFIX}${suffix}`;
  }

  private isUniqueConstraintError(
    error: unknown,
  ): error is Prisma.PrismaClientKnownRequestError {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    );
  }

  private getRewardPerInvite(): number {
    const raw = this.config.get<string>("INVITE_REWARD_CREDITS");
    const parsed = Number(raw ?? 1);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return 1;
    }
    return Math.floor(parsed);
  }

  private getInviteRewardMode(): InviteRewardMode {
    const raw = String(this.config.get<string>("INVITE_REWARD_MODE") ?? "")
      .trim()
      .toLowerCase();
    if (raw === "on_bind") {
      return "on_bind";
    }
    return DEFAULT_INVITE_REWARD_MODE;
  }

  private async ensureInviteRewardLedger(
    db: DbLike,
    inviterUserId: string,
    rewardRefId: string,
    rewardCredits: number,
  ): Promise<void> {
    const ledgerRecord = await db.creditLedger.findFirst({
      where: {
        refType: INVITE_LEDGER_REF_TYPE,
        refId: rewardRefId,
      },
      select: {
        id: true,
      },
    });

    if (ledgerRecord) {
      return;
    }

    await db.creditLedger.create({
      data: {
        userId: inviterUserId,
        delta: rewardCredits,
        reason: "invite_reward",
        refType: INVITE_LEDGER_REF_TYPE,
        refId: rewardRefId,
      },
    });
  }
}
