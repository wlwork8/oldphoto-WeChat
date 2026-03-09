import { Injectable, Logger } from "@nestjs/common";
import { TaskStatus } from "@prisma/client";
import { createHash, timingSafeEqual } from "node:crypto";
import { AiService } from "../ai/ai.service";
import { InviteService } from "../invite/invite.service";
import { PrismaService } from "../prisma/prisma.service";
import { StorageService } from "../storage/storage.service";

@Injectable()
export class TaskProcessorService {
  private readonly logger = new Logger(TaskProcessorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiService: AiService,
    private readonly storageService: StorageService,
    private readonly inviteService: InviteService,
  ) {}

  async processTask(taskId: string): Promise<void> {
    const task = await this.prisma.photoTask.findUnique({
      where: { id: taskId },
    });

    if (!task) {
      this.logger.warn(`Task ${taskId} not found, skip.`);
      return;
    }

    if (task.status === TaskStatus.succeeded) {
      return;
    }

    await this.prisma.photoTask.update({
      where: { id: task.id },
      data: {
        status: TaskStatus.running,
        startedAt: task.startedAt ?? new Date(),
      },
    });

    try {
      const inputUrl = await this.storageService.getReadableUrl(task.inputKey);
      const result = await this.aiService.restorePhoto({
        taskId: task.id,
        inputKey: task.inputKey,
        inputUrl,
        mode: task.mode,
      });
      this.logger.log(
        `Restore provider output. taskId=${task.id} provider=${result.provider} providerJobId=${
          result.providerJobId ?? "unknown"
        }`,
      );
      const outputKey = String(result.outputKey ?? "").trim();
      const outputUrl = String(result.outputUrl ?? "").trim();
      if (!outputKey && !outputUrl) {
        throw new Error("restore_provider_empty_output");
      }
      if (outputKey && outputKey === task.inputKey) {
        throw new Error("restore_provider_returned_original_key");
      }
      if (outputUrl && outputUrl === inputUrl) {
        throw new Error("restore_provider_returned_original_url");
      }
      const outputRefForVerify = outputKey || outputUrl;
      const identicalBinary = await this.isIdenticalBinaryOutput(
        task.inputKey,
        outputRefForVerify,
      );
      if (identicalBinary) {
        throw new Error("restore_provider_identical_binary_output");
      }

      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.photoTask.updateMany({
          where: {
            id: task.id,
            status: {
              not: TaskStatus.succeeded,
            },
          },
          data: {
            status: TaskStatus.succeeded,
            provider: result.provider,
            providerJobId: result.providerJobId,
            outputKey: outputKey || null,
            outputUrl: outputUrl || null,
            finishedAt: new Date(),
            errorMessage: null,
          },
        });

        if (updated.count < 1) {
          return;
        }

        await this.inviteService.grantRewardForSucceededInviteeTask(
          tx,
          task.userId,
          task.id,
        );
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "unknown_task_processing_error";
      await this.failTaskAndRefund(task.id, message);
      throw error;
    }
  }

  private async failTaskAndRefund(taskId: string, errorMessage: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.photoTask.update({
        where: { id: taskId },
        data: {
          status: TaskStatus.failed,
          finishedAt: new Date(),
          errorMessage: errorMessage.slice(0, 500),
        },
      });

      const refunded = await tx.creditLedger.findFirst({
        where: {
          refType: "photo_task_refund",
          refId: taskId,
        },
      });

      if (!refunded) {
        const task = await tx.photoTask.findUniqueOrThrow({ where: { id: taskId } });
        await tx.creditLedger.create({
          data: {
            userId: task.userId,
            delta: 1,
            reason: "task_refund",
            refType: "photo_task_refund",
            refId: taskId,
          },
        });
      }
    });
  }

  private async isIdenticalBinaryOutput(
    inputRef: string,
    outputRef: string,
  ): Promise<boolean> {
    try {
      const [inputObject, outputObject] = await Promise.all([
        this.storageService.readObject(inputRef),
        this.storageService.readObject(outputRef),
      ]);
      if (inputObject.buffer.length !== outputObject.buffer.length) {
        return false;
      }

      const inputDigest = createHash("sha256").update(inputObject.buffer).digest();
      const outputDigest = createHash("sha256").update(outputObject.buffer).digest();
      return timingSafeEqual(inputDigest, outputDigest);
    } catch (error) {
      this.logger.warn(
        `Skip identical-binary verify. input=${inputRef} output=${outputRef} error=${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
