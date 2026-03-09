import { IsOptional, IsString, MaxLength } from "class-validator";

export class CreateOrderDto {
  @IsString()
  @MaxLength(32)
  productCode!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  taskId?: string;
}
