import { Module } from "@nestjs/common";
import { AiModule } from "../ai/ai.module";
import { InviteModule } from "../invite/invite.module";
import { ModerationModule } from "../moderation/moderation.module";
import { PaymentsModule } from "../payments/payments.module";
import { StorageModule } from "../storage/storage.module";
import { TaskProcessorService } from "./task-processor.service";
import { TaskQueueService } from "./task-queue.service";
import { TasksController } from "./tasks.controller";
import { TasksService } from "./tasks.service";

@Module({
  imports: [ModerationModule, AiModule, StorageModule, InviteModule, PaymentsModule],
  controllers: [TasksController],
  providers: [TasksService, TaskQueueService, TaskProcessorService],
})
export class TasksModule {}
