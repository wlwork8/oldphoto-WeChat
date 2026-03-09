import { IsString, Matches } from "class-validator";

export class BindInviteDto {
  @IsString()
  @Matches(/^siyi[a-z0-9]{4,16}$/i, {
    message: "inviteCode format is invalid.",
  })
  inviteCode!: string;
}
