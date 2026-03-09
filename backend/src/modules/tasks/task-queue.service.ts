import { setTimeout as sleep } from "node:timers/promises";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Job, Queue, Worker } from "bullmq";
import IORedis from "ioredis";
import { TaskProcessorService } from "./task-processor.service";
import { TASK_QUEUE_NAME } from "./tasks.constants";

const DEFAULT_TASK_WORKER_CONCURRENCY = 4;
const MAX_TASK_WORKER_CONCURRENCY = 32;

@Injectable()
export class TaskQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TaskQueueService.name);
  private redis?: IORedis;
  private queue?: Queue;
  private worker?: Worker;
  private readonly enqueueTimeoutMs = 1500;

  constructor(
    private readonly config: ConfigService,
    private readonly processor: TaskProcessorService,
  ) {}

  async onModuleInit(): Promise<void> {
    const redisUrl = this.config.get<string>("REDIS_URL") ?? "redis://localhost:6379";
    const workerConcurrency = this.readWorkerConcurrency();

    try {
      const reachable = await this.probeRedis(redisUrl);
      if (!reachable) {
        this.logger.warn("Redis unavailable at startup, fallback to inline processing.");
        return;
      }

      this.redis = new IORedis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });

      this.queue = new Queue(TASK_QUEUE_NAME, { connection: this.redis });
      this.worker = new Worker(
        TASK_QUEUE_NAME,
        async (job: Job<{ taskId: string }>) => {
          await this.processor.processTask(job.data.taskId);
        },
        {
          connection: this.redis,
          concurrency: workerConcurrency,
        },
      );

      this.worker.on("failed", (job, error) => {
        this.logger.error(
          `Job ${job?.id ?? "unknown"} failed: ${error.message}`,
          error.stack,
        );
      });
    } catch (error) {
      this.logger.warn(
        `BullMQ unavailable, falling back to inline processing. ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
    }
  }

  async enqueue(taskId: string): Promise<void> {
    if (!this.queue) {
      void this.processor.processTask(taskId).catch((error) => {
        this.logger.error(
          `Inline task processing failed for ${taskId}: ${error.message}`,
          error.stack,
        );
      });
      return;
    }

    try {
      await Promise.race([
        this.queue.add(
          "restore",
          { taskId },
          {
            jobId: taskId,
            attempts: 2,
            backoff: {
              type: "exponential",
              delay: 3_000,
            },
            removeOnComplete: true,
            removeOnFail: false,
          },
        ),
        sleep(this.enqueueTimeoutMs).then(() => {
          throw new Error("queue_add_timeout");
        }),
      ]);
      return;
    } catch (error) {
      this.logger.warn(
        `Queue add unavailable, fallback to inline processing for ${taskId}: ${
          error instanceof Error ? error.message : "unknown error"
        }`,
      );
      this.disableQueueMode();
      void this.processor.processTask(taskId).catch((inlineError) => {
        this.logger.error(
          `Inline task processing failed for ${taskId}: ${inlineError.message}`,
          inlineError.stack,
        );
      });
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.disableQueueMode();
  }

  private async probeRedis(redisUrl: string): Promise<boolean> {
    const probe = new IORedis(redisUrl, {
      lazyConnect: true,
      connectTimeout: 1000,
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      retryStrategy: () => null,
    });

    try {
      await Promise.race([
        probe.connect(),
        sleep(1200).then(() => {
          throw new Error("redis_connect_timeout");
        }),
      ]);
      await probe.ping();
      return true;
    } catch {
      return false;
    } finally {
      await probe.quit().catch(() => undefined);
    }
  }

  private async disableQueueMode(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
    await this.queue?.close().catch(() => undefined);
    await this.redis?.quit().catch(() => undefined);
    this.worker = undefined;
    this.queue = undefined;
    this.redis = undefined;
  }

  private readWorkerConcurrency(): number {
    const raw = this.config.get<string>("TASK_WORKER_CONCURRENCY");
    if (!raw) {
      return DEFAULT_TASK_WORKER_CONCURRENCY;
    }

    const parsed = Number(raw.trim());
    if (
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > MAX_TASK_WORKER_CONCURRENCY
    ) {
      this.logger.warn(
        `Invalid TASK_WORKER_CONCURRENCY=${raw}, fallback to ${DEFAULT_TASK_WORKER_CONCURRENCY}. allowed=1-${MAX_TASK_WORKER_CONCURRENCY}`,
      );
      return DEFAULT_TASK_WORKER_CONCURRENCY;
    }

    return parsed;
  }
}
