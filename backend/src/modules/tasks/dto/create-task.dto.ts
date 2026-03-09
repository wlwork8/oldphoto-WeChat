import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";

export const RESTORE_MODES = [
  "restore_color_scratch",
  "restore_only",
  "colorize_only",
  "scratch_only",
] as const;
const MANAGED_INPUT_KEY_PATTERN = /^(local|raw)\/[a-zA-Z0-9/_\-.]+$/;

export type RestoreMode = (typeof RESTORE_MODES)[number];

export class CreateTaskDto {
  @IsString()
  @MaxLength(256)
  @Matches(MANAGED_INPUT_KEY_PATTERN, {
    message:
      "inputKey must start with local/ or raw/ and contain only letters, numbers, /, -, _, .",
  })
  inputKey!: string;

  @IsOptional()
  @IsIn(RESTORE_MODES)
  mode?: RestoreMode;
}
