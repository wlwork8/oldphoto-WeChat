import { BadRequestException } from "@nestjs/common";
import { PaymentStatus, TaskStatus, TaskUnlockSource } from "@prisma/client";
import { TasksService } from "../../src/modules/tasks/tasks.service";

jest.mock("../../src/modules/storage/storage.service", () => ({
  StorageService: class StorageService {},
}));

jest.mock("../../src/modules/moderation/moderation.service", () => ({
  ModerationService: class ModerationService {},
}));

describe("TasksService", () => {
  function createService() {
    const paymentsService = {
      confirmOrder: jest.fn(),
    };
    const prisma: any = {
      photoTask: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      paymentOrder: {
        findFirst: jest.fn(),
      },
      creditLedger: {
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      $transaction: jest.fn(async (callback) => callback(prisma)),
    };

    const service = new TasksService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      paymentsService as never,
    );

    return { service, prisma, paymentsService };
  }

  it("only unlocks a task when a paid HD unlock order exists for that task", async () => {
    const { service, prisma, paymentsService } = createService();
    const unlockedAt = new Date("2026-03-09T08:00:00.000Z");

    prisma.photoTask.findFirst.mockResolvedValue({
      id: "task-1",
      status: TaskStatus.succeeded,
      isHdUnlocked: false,
      hdUnlockSource: null,
      hdUnlockedAt: null,
    });
    prisma.paymentOrder.findFirst.mockResolvedValue({
      id: "order-1",
    });
    prisma.creditLedger.findFirst.mockResolvedValue(null);
    prisma.creditLedger.create.mockResolvedValue({ id: 1 });
    paymentsService.confirmOrder.mockResolvedValue({
      orderId: "order-1",
      outTradeNo: "202603090001",
      paid: true,
      state: "SUCCESS",
    });
    prisma.photoTask.update.mockResolvedValue({
      id: "task-1",
      isHdUnlocked: true,
      hdUnlockSource: TaskUnlockSource.payment,
      hdUnlockedAt: unlockedAt,
    });

    const result = await service.markTaskUnlocked(
      "user-1",
      "task-1",
      "payment",
      "order-1",
    );

    expect(paymentsService.confirmOrder).toHaveBeenCalledWith(
      "user-1",
      "order-1",
    );
    expect(prisma.paymentOrder.findFirst).toHaveBeenCalledWith({
      where: {
        id: "order-1",
        userId: "user-1",
        productCode: "pack_hd_9_9",
        status: PaymentStatus.paid,
      },
      select: {
        id: true,
      },
    });
    expect(result).toEqual({
      taskId: "task-1",
      hdUnlocked: true,
      hdUnlockSource: TaskUnlockSource.payment,
      hdUnlockedAt: unlockedAt.toISOString(),
    });
  });

  it("rejects payment unlock when order confirmation is still pending", async () => {
    const { service, prisma, paymentsService } = createService();

    prisma.photoTask.findFirst.mockResolvedValue({
      id: "task-1",
      status: TaskStatus.succeeded,
      isHdUnlocked: false,
      hdUnlockSource: null,
      hdUnlockedAt: null,
    });
    paymentsService.confirmOrder.mockResolvedValue({
      orderId: "order-1",
      outTradeNo: "202603090001",
      paid: false,
      state: "PENDING",
    });

    await expect(
      service.markTaskUnlocked("user-1", "task-1", "payment", "order-1"),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.paymentOrder.findFirst).not.toHaveBeenCalled();
    expect(prisma.creditLedger.create).not.toHaveBeenCalled();
    expect(prisma.photoTask.update).not.toHaveBeenCalled();
  });
});
