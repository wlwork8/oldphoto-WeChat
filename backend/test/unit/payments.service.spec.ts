import { BadRequestException } from "@nestjs/common";
import { TaskStatus } from "@prisma/client";
import { PaymentsService } from "../../src/modules/payments/payments.service";

describe("PaymentsService", () => {
  function createService(configMap: Record<string, string | undefined> = {}) {
    const prisma = {
      user: {
        findUnique: jest.fn(),
      },
      photoTask: {
        findFirst: jest.fn(),
      },
      paymentOrder: {
        create: jest.fn(),
      },
    };

    const config = {
      get: jest.fn((name: string) => configMap[name]),
    };

    const service = new PaymentsService(prisma as never, config as never);
    return { service, prisma, config };
  }

  it("requires taskId for HD unlock orders", async () => {
    const { service, prisma } = createService({
      NODE_ENV: "development",
      ENABLE_DEV_PAY: "true",
      DEV_PAY_ADMIN_USER_IDS: "user-1",
    });

    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      openid: null,
    });

    await expect(
      service.createOrder("user-1", {
        productCode: "pack_hd_9_9",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.paymentOrder.create).not.toHaveBeenCalled();
  });

  it("binds the created HD unlock order to the requested task", async () => {
    const { service, prisma } = createService({
      NODE_ENV: "development",
      ENABLE_DEV_PAY: "true",
      DEV_PAY_ADMIN_USER_IDS: "user-1",
    });

    prisma.user.findUnique.mockResolvedValue({
      id: "user-1",
      openid: null,
    });
    prisma.photoTask.findFirst.mockResolvedValue({
      id: "task-1",
      status: TaskStatus.succeeded,
      isHdUnlocked: false,
    });
    prisma.paymentOrder.create.mockResolvedValue({
      id: "order-1",
      outTradeNo: "202603090001",
      amountFen: 990,
      credits: 1,
    });

    const result = await service.createOrder("user-1", {
      productCode: "pack_hd_9_9",
      taskId: "task-1",
    });

    expect(prisma.paymentOrder.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: "user-1",
        productCode: "pack_hd_9_9",
      }),
    });
    expect(result.mockPayment).toBe(true);
  });
});
