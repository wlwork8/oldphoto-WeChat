import { Body, Controller, Delete, Get, Param, Post } from "@nestjs/common";
import { TaskUnlockSource } from "@prisma/client";
import { CurrentUserId } from "../../common/decorators/current-user-id.decorator";
import { CreateTaskDto } from "./dto/create-task.dto";
import { UnlockTaskDto } from "./dto/unlock-task.dto";
import { TasksService } from "./tasks.service";

type TaskListItem = {
  taskId: string;
  status: string;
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
};

@Controller("tasks")
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  @Get()
  async listTasks(@CurrentUserId() userId: string): Promise<Array<TaskListItem>> {
    return this.listTasksCompat(userId);
  }

  @Get("list")
  async listTasksAlias(
    @CurrentUserId() userId: string,
  ): Promise<Array<TaskListItem>> {
    return this.listTasksCompat(userId);
  }

  @Post()
  async createTask(
    @CurrentUserId() userId: string,
    @Body() dto: CreateTaskDto,
  ): Promise<{
    taskId: string;
    status: string;
    consumedCredits: number;
    trialCreditsGranted: number;
  }> {
    return this.tasksService.createTask(userId, dto);
  }

  @Get("eligibility")
  async getCreateEligibility(
    @CurrentUserId() userId: string,
  ): Promise<{
    canCreateTask: boolean;
    balance: number;
    potentialTrialCredits: number;
    reason: string | null;
  }> {
    return this.tasksService.getCreateEligibility(userId);
  }

  @Get(":taskId")
  async getTask(
    @CurrentUserId() userId: string,
    @Param("taskId") taskId: string,
  ): Promise<{
    taskId: string;
    status: string;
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
    return this.tasksService.getTask(userId, taskId);
  }

  @Post(":taskId/unlock")
  async markTaskUnlocked(
    @CurrentUserId() userId: string,
    @Param("taskId") taskId: string,
    @Body() dto: UnlockTaskDto,
  ): Promise<{
    taskId: string;
    hdUnlocked: boolean;
    hdUnlockSource: TaskUnlockSource;
    hdUnlockedAt: string;
  }> {
    return this.tasksService.markTaskUnlocked(
      userId,
      taskId,
      dto.source,
      dto.orderId,
    );
  }

  @Delete(":taskId")
  async deleteTask(
    @CurrentUserId() userId: string,
    @Param("taskId") taskId: string,
  ): Promise<{ taskId: string; deleted: boolean }> {
    return this.tasksService.deleteTask(userId, taskId);
  }

  private async listTasksCompat(userId: string): Promise<Array<TaskListItem>> {
    const service = this.tasksService as unknown as Record<string, unknown>;
    const listMethodCandidates = [
      "listTasks",
      "listTask",
      "getTasks",
      "getTaskList",
      "listHistory",
    ];

    for (const methodName of listMethodCandidates) {
      const fn = service[methodName];
      if (typeof fn === "function") {
        return (fn as (uid: string) => Promise<Array<TaskListItem>>).call(
          this.tasksService,
          userId,
        );
      }
    }

    // Fallback for mixed-version deploys: query history directly if service internals exist.
    const prisma = service.prisma as
      | {
          photoTask?: {
            findMany?: (args: {
              where: { userId: string };
              orderBy: { createdAt: "desc" };
              take: number;
            }) => Promise<
              Array<{
                id: string;
                status: string;
                mode: string;
                provider: string | null;
                providerJobId: string | null;
                inputKey: string;
                outputKey: string | null;
                errorMessage: string | null;
                isHdUnlocked: boolean;
                hdUnlockSource: TaskUnlockSource | null;
                hdUnlockedAt: Date | null;
                createdAt: Date;
                updatedAt: Date;
              }>
            >;
          };
        }
      | undefined;
    const storageService = service.storageService as
      | {
          getReadableUrl?: (key: string) => Promise<string>;
          resolveTaskResultUrl?: (task: {
            outputKey: string | null;
            inputKey: string;
          }) => Promise<string | null>;
        }
      | undefined;

    if (
      !prisma?.photoTask?.findMany ||
      !storageService?.getReadableUrl ||
      !storageService?.resolveTaskResultUrl
    ) {
      return [];
    }

    const tasks = await prisma.photoTask.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 30,
    });

    return Promise.all(
      tasks.map(async (task) => ({
        taskId: task.id,
        status: task.status,
        mode: task.mode,
        provider: task.provider,
        providerJobId: task.providerJobId,
        inputKey: task.inputKey,
        inputUrl: await storageService.getReadableUrl!(task.inputKey),
        outputKey: task.outputKey,
        resultUrl: await storageService.resolveTaskResultUrl!(task),
        errorMessage: task.errorMessage,
        hdUnlocked: task.isHdUnlocked,
        hdUnlockSource: task.hdUnlockSource,
        hdUnlockedAt: task.hdUnlockedAt ? task.hdUnlockedAt.toISOString() : null,
        createdAt: task.createdAt.toISOString(),
        updatedAt: task.updatedAt.toISOString(),
      })),
    );
  }
}
