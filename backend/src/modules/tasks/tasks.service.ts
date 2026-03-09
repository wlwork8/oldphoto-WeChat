import {
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { PaymentStatus, Prisma, TaskStatus, TaskUnlockSource } from "@prisma/client";
import { extname } from "node:path";
import { ModerationService } from "../moderation/moderation.service";
import { PaymentsService } from "../payments/payments.service";
import { PrismaService } from "../prisma/prisma.service";
import { StorageService } from "../storage/storage.service";
import { CreateTaskDto } from "./dto/create-task.dto";
import { TaskUnlockSourceDto } from "./dto/unlock-task.dto";
import { TaskQueueService } from "./task-queue.service";

const INVALID_IMAGE_INPUT_MESSAGE =
  "仅支持 JPG/PNG/WEBP 图片，请重新上传后重试。";
const HD_UNLOCK_PRODUCT_CODE = "pack_hd_9_9";
const HD_UNLOCK_PAYMENT_REF_TYPE = "hd_unlock_payment_use";
type SupportedImageFormat = "jpeg" | "png" | "webp";

const IMAGE_FORMAT_BY_EXTENSION: Record<string, SupportedImageFormat> = {
  ".jpg": "jpeg",
  ".jpeg": "jpeg",
  ".png": "png",
  ".webp": "webp",
};

const IMAGE_FORMAT_BY_MIME_TYPE: Record<string, SupportedImageFormat> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
};

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queueService: TaskQueueService,
    private readonly storageService: StorageService,
    private readonly moderationService: ModerationService,
    private readonly paymentsService: PaymentsService,
  ) {}

  async createTask(userId: string, dto: CreateTaskDto): Promise<{
    taskId: string;
    status: TaskStatus;
    consumedCredits: number;
    trialCreditsGranted: number;
  }> {
    await this.prisma.user.upsert({
      where: { id: userId },
      update: {},
      create: { id: userId },
    });

    const normalizedInputKey = this.normalizeTaskInputKeyOrThrow(dto.inputKey);
    await this.assertInputObjectIsSupportedImageOrThrow(normalizedInputKey);
    const moderation = await this.moderationService.checkObjectKey(normalizedInputKey);
    if (!moderation.allowed) {
      throw new BadRequestException(
        moderation.reason ?? "图片审核未通过，请更换图片后重试。",
      );
    }

    const task = await this.prisma.photoTask.create({
      data: {
        userId,
        inputKey: normalizedInputKey,
        mode: dto.mode ?? "restore_color_scratch",
        status: TaskStatus.queued,
      },
    });

    try {
      await this.queueService.enqueue(task.id);
    } catch (error) {
      await this.prisma.photoTask.update({
        where: { id: task.id },
        data: {
          status: TaskStatus.failed,
          finishedAt: new Date(),
          errorMessage: "queue_enqueue_failed",
        },
      });

      throw new InternalServerErrorException(
        `Failed to enqueue task: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }

    return {
      taskId: task.id,
      status: task.status,
      consumedCredits: 0,
      trialCreditsGranted: 0,
    };
  }

  async getTask(userId: string, taskId: string): Promise<{
    taskId: string;
    status: TaskStatus;
    mode: string;
    provider: string | null;
    providerJobId: string | null;
    inputKey: string;
    inputUrl: string;
    outputKey: string | null;
    resultUrl: string | null;
    errorMessage: string | null;
    hdUnlocked: boolean;
    hdUnlockSource: TaskUnlockSource | null;
    hdUnlockedAt: string | null;
    createdAt: string;
    updatedAt: string;
  }> {
    const task = await this.prisma.photoTask.findFirst({
      where: { id: taskId, userId },
    });

    if (!task) {
      throw new NotFoundException("Task not found.");
    }

    return {
      taskId: task.id,
      status: task.status,
      mode: task.mode,
      provider: task.provider,
      providerJobId: task.providerJobId,
      inputKey: task.inputKey,
      inputUrl: await this.storageService.getReadableUrl(task.inputKey),
      outputKey: task.outputKey,
      resultUrl: await this.storageService.resolveTaskResultUrl(task),
      errorMessage: task.errorMessage,
      hdUnlocked: task.isHdUnlocked,
      hdUnlockSource: task.hdUnlockSource,
      hdUnlockedAt: task.hdUnlockedAt ? task.hdUnlockedAt.toISOString() : null,
      createdAt: task.createdAt.toISOString(),
      updatedAt: task.updatedAt.toISOString(),
    };
  }

  async markTaskUnlocked(
    userId: string,
    taskId: string,
    source: TaskUnlockSourceDto,
    orderId?: string,
  ): Promise<{
    taskId: string;
    hdUnlocked: boolean;
    hdUnlockSource: TaskUnlockSource;
    hdUnlockedAt: string;
  }> {
    const startedAt = Date.now();
    const task = await this.prisma.photoTask.findFirst({
      where: { id: taskId, userId },
      select: {
        id: true,
        status: true,
        isHdUnlocked: true,
        hdUnlockSource: true,
        hdUnlockedAt: true,
      },
    });
    if (!task) {
      throw new NotFoundException("Task not found.");
    }

    if (task.status !== TaskStatus.succeeded) {
      throw new BadRequestException("Task is not completed yet.");
    }

    if (task.isHdUnlocked) {
      this.logger.log(
        `task.unlock total_ms=${Date.now() - startedAt} userId=${userId} taskId=${taskId} source=${source} mode=already_unlocked`,
      );
      return {
        taskId: task.id,
        hdUnlocked: true,
        hdUnlockSource: task.hdUnlockSource ?? TaskUnlockSource.payment,
        hdUnlockedAt: (task.hdUnlockedAt ?? new Date()).toISOString(),
      };
    }

    const normalizedOrderId =
      source === "payment"
        ? await this.confirmPaidHdUnlockOrder(userId, orderId)
        : "";

    const unlockSource =
      source === "share" ? TaskUnlockSource.share : TaskUnlockSource.payment;

    const now = new Date();
    const unlockedTask = await this.prisma.$transaction(async (tx) => {
      if (source === "payment") {
        await this.assertPaidHdUnlockOrderAvailable(
          tx,
          userId,
          normalizedOrderId,
        );
      }

      return tx.photoTask.update({
        where: { id: task.id },
        data: {
          isHdUnlocked: true,
          hdUnlockSource: unlockSource,
          hdUnlockedAt: now,
        },
        select: {
          id: true,
          isHdUnlocked: true,
          hdUnlockSource: true,
          hdUnlockedAt: true,
        },
      });
    });

    this.logger.log(
      `task.unlock total_ms=${Date.now() - startedAt} userId=${userId} taskId=${taskId} source=${source}`,
    );

    return {
      taskId: unlockedTask.id,
      hdUnlocked: unlockedTask.isHdUnlocked,
      hdUnlockSource: unlockedTask.hdUnlockSource ?? unlockSource,
      hdUnlockedAt: (unlockedTask.hdUnlockedAt ?? now).toISOString(),
    };
  }

  async deleteTask(
    userId: string,
    taskId: string,
  ): Promise<{ taskId: string; deleted: boolean }> {
    const task = await this.prisma.photoTask.findFirst({
      where: { id: taskId, userId },
    });
    if (!task) {
      throw new NotFoundException("Task not found.");
    }

    if (task.status === TaskStatus.queued || task.status === TaskStatus.running) {
      throw new BadRequestException("Task is processing and cannot be deleted yet.");
    }

    const mediaRefs = [task.inputKey, task.outputKey].filter(
      (value): value is string => Boolean(value),
    );
    await this.prisma.photoTask.delete({
      where: { id: task.id },
    });

    void this.cleanupTaskMedia(task.id, mediaRefs);
    return { taskId: task.id, deleted: true };
  }

  async listTasks(userId: string): Promise<
    Array<{
      taskId: string;
      status: TaskStatus;
      mode: string;
      provider: string | null;
      providerJobId: string | null;
      inputKey: string;
      inputUrl: string;
      outputKey: string | null;
      resultUrl: string | null;
      errorMessage: string | null;
      hdUnlocked: boolean;
      hdUnlockSource: TaskUnlockSource | null;
      hdUnlockedAt: string | null;
      createdAt: string;
      updatedAt: string;
    }>
  > {
    const tasks = await this.prisma.photoTask.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 30,
    });

    const mapped = await Promise.all(
      tasks.map(async (task) => ({
        taskId: task.id,
        status: task.status,
        mode: task.mode,
        provider: task.provider,
        providerJobId: task.providerJobId,
        inputKey: task.inputKey,
        inputUrl: await this.storageService.getReadableUrl(task.inputKey),
        outputKey: task.outputKey,
        resultUrl: await this.storageService.resolveTaskResultUrl(task),
        errorMessage: task.errorMessage,
        hdUnlocked: task.isHdUnlocked,
        hdUnlockSource: task.hdUnlockSource,
        hdUnlockedAt: task.hdUnlockedAt ? task.hdUnlockedAt.toISOString() : null,
        createdAt: task.createdAt.toISOString(),
        updatedAt: task.updatedAt.toISOString(),
      })),
    );

    return mapped;
  }

  async getCreateEligibility(userId: string): Promise<{
    canCreateTask: boolean;
    balance: number;
    potentialTrialCredits: number;
    reason: string | null;
  }> {
    await this.prisma.user.upsert({
      where: { id: userId },
      update: {},
      create: { id: userId },
    });

    return {
      canCreateTask: true,
      balance: 0,
      potentialTrialCredits: 0,
      reason: null,
    };
  }

  private async confirmPaidHdUnlockOrder(
    userId: string,
    rawOrderId?: string,
  ): Promise<string> {
    const normalizedOrderId = String(rawOrderId || "").trim();
    if (!normalizedOrderId) {
      throw new BadRequestException(
        "orderId is required for payment unlock.",
      );
    }

    const confirmed = await this.paymentsService.confirmOrder(
      userId,
      normalizedOrderId,
    );
    if (!confirmed.paid) {
      throw new BadRequestException("Payment is not confirmed yet.");
    }

    return normalizedOrderId;
  }

  private async assertPaidHdUnlockOrderAvailable(
    tx: Prisma.TransactionClient,
    userId: string,
    orderId: string,
  ): Promise<void> {
    const paidOrder = await tx.paymentOrder.findFirst({
      where: {
        id: orderId,
        userId,
        productCode: HD_UNLOCK_PRODUCT_CODE,
        status: PaymentStatus.paid,
      },
      select: {
        id: true,
      },
    });

    if (!paidOrder) {
      throw new BadRequestException(
        "No paid HD unlock order found for the current task.",
      );
    }

    const existingUse = await tx.creditLedger.findFirst({
      where: {
        refType: HD_UNLOCK_PAYMENT_REF_TYPE,
        refId: paidOrder.id,
      },
      select: {
        id: true,
      },
    });
    if (existingUse) {
      throw new BadRequestException(
        "The payment order has already been used to unlock another task.",
      );
    }

    await tx.creditLedger.create({
      data: {
        userId,
        delta: 0,
        reason: "hd_unlock_payment_use",
        refType: HD_UNLOCK_PAYMENT_REF_TYPE,
        refId: paidOrder.id,
      },
    });
  }

  private async cleanupTaskMedia(taskId: string, mediaRefs: string[]): Promise<void> {
    const uniqueRefs = [...new Set(mediaRefs.map((item) => item.trim()).filter(Boolean))];
    await Promise.all(
      uniqueRefs.map(async (ref) => {
        try {
          const stillReferenced = await this.prisma.photoTask.count({
            where: {
              OR: [{ inputKey: ref }, { outputKey: ref }],
            },
          });
          if (stillReferenced > 0) {
            return;
          }

          await this.storageService.deleteObject(ref);
        } catch (error) {
          this.logger.warn(
            `Failed to delete media for task ${taskId}: ${ref}. ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
      }),
    );
  }

  private normalizeTaskInputKeyOrThrow(inputKey: string): string {
    try {
      return this.storageService.normalizeTaskInputKey(inputKey);
    } catch (_error) {
      throw new BadRequestException(
        "Invalid inputKey. Please upload image again and retry.",
      );
    }
  }

  private async assertInputObjectIsSupportedImageOrThrow(
    normalizedInputKey: string,
  ): Promise<void> {
    const extensionFormat = this.resolveImageFormatByExtension(normalizedInputKey);
    if (!extensionFormat) {
      throw new BadRequestException(INVALID_IMAGE_INPUT_MESSAGE);
    }

    let source: { buffer: Buffer; mimeType?: string };
    try {
      source = await this.storageService.readObject(normalizedInputKey);
    } catch (error) {
      this.logger.warn(
        `Failed to read input object before moderation. key=${normalizedInputKey} error=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw new BadRequestException("图片文件读取失败，请重新上传后重试。");
    }

    const magicFormat = this.detectImageFormatByMagic(source.buffer);
    if (!magicFormat) {
      throw new BadRequestException(INVALID_IMAGE_INPUT_MESSAGE);
    }

    if (magicFormat !== extensionFormat) {
      throw new BadRequestException(INVALID_IMAGE_INPUT_MESSAGE);
    }

    const mimeFormat = this.resolveImageFormatByMimeType(source.mimeType);
    if (mimeFormat && mimeFormat !== magicFormat) {
      throw new BadRequestException(INVALID_IMAGE_INPUT_MESSAGE);
    }
  }

  private resolveImageFormatByExtension(
    objectKey: string,
  ): SupportedImageFormat | undefined {
    const extension = extname(objectKey).toLowerCase();
    return IMAGE_FORMAT_BY_EXTENSION[extension];
  }

  private resolveImageFormatByMimeType(
    mimeType?: string,
  ): SupportedImageFormat | undefined {
    const normalized = String(mimeType || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!normalized) {
      return undefined;
    }

    return IMAGE_FORMAT_BY_MIME_TYPE[normalized];
  }

  private detectImageFormatByMagic(buffer: Buffer): SupportedImageFormat | undefined {
    if (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    ) {
      return "png";
    }

    if (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    ) {
      return "jpeg";
    }

    if (
      buffer.length >= 12 &&
      buffer.toString("ascii", 0, 4) === "RIFF" &&
      buffer.toString("ascii", 8, 12) === "WEBP"
    ) {
      return "webp";
    }

    return undefined;
  }

}
