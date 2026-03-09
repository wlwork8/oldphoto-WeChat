import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export const TASK_UNLOCK_SOURCES = ["share", "payment"] as const;
export type TaskUnlockSourceDto = (typeof TASK_UNLOCK_SOURCES)[number];

export class UnlockTaskDto {
  @IsIn(TASK_UNLOCK_SOURCES)
  source!: TaskUnlockSourceDto;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  orderId?: string;
}
