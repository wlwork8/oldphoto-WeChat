import { Injectable } from "@nestjs/common";
import { Prisma, PrismaClient } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";

type DbLike = PrismaService | Prisma.TransactionClient | PrismaClient;

@Injectable()
export class CreditsService {
  constructor(private readonly prisma: PrismaService) {}

  async getBalance(userId: string): Promise<number> {
    const result = await this.prisma.creditLedger.aggregate({
      _sum: { delta: true },
      where: { userId },
    });

    return result._sum.delta ?? 0;
  }

  async addLedger(
    db: DbLike,
    params: {
      userId: string;
      delta: number;
      reason: string;
      refType?: string;
      refId?: string;
    },
  ): Promise<void> {
    await db.creditLedger.create({
      data: {
        userId: params.userId,
        delta: params.delta,
        reason: params.reason,
        refType: params.refType,
        refId: params.refId,
      },
    });
  }

  async listLedger(
    userId: string,
    pageRaw?: number,
    pageSizeRaw?: number,
  ): Promise<{
    page: number;
    pageSize: number;
    hasMore: boolean;
    total: number;
    items: Array<{
      id: number;
      delta: number;
      reason: string;
      refType: string | null;
      refId: string | null;
      createdAt: string;
    }>;
  }> {
    const page = Number.isFinite(pageRaw) ? Math.max(1, Math.floor(pageRaw ?? 1)) : 1;
    const pageSize = Number.isFinite(pageSizeRaw)
      ? Math.max(1, Math.min(50, Math.floor(pageSizeRaw ?? 20)))
      : 20;
    const skip = (page - 1) * pageSize;

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.creditLedger.count({
        where: { userId },
      }),
      this.prisma.creditLedger.findMany({
        where: { userId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take: pageSize,
        select: {
          id: true,
          delta: true,
          reason: true,
          refType: true,
          refId: true,
          createdAt: true,
        },
      }),
    ]);

    const items = rows.map((row) => ({
      id: row.id,
      delta: row.delta,
      reason: row.reason,
      refType: row.refType,
      refId: row.refId,
      createdAt: row.createdAt.toISOString(),
    }));

    return {
      page,
      pageSize,
      hasMore: skip + items.length < total,
      total,
      items,
    };
  }
}
