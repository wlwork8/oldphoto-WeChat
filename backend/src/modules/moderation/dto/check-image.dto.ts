import { IsString, Matches, MaxLength } from "class-validator";

const MANAGED_INPUT_KEY_PATTERN = /^(local|raw)\/[a-zA-Z0-9/_\-.]+$/;

export class CheckImageDto {
  @IsString()
  @MaxLength(256)
  @Matches(MANAGED_INPUT_KEY_PATTERN, {
    message:
      "inputKey must start with local/ or raw/ and contain only letters, numbers, /, -, _, .",
  })
  inputKey!: string;
}
