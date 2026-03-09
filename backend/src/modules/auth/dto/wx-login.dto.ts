import { IsOptional, IsString, MaxLength } from "class-validator";

export class WxLoginDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  legacyUserId?: string;
}
