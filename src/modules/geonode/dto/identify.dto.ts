import { IsInt, IsOptional, IsString, Min, MinLength } from 'class-validator';

export class IdentifyDto {
  @IsString()
  @MinLength(1)
  layer: string;

  @IsString()
  @MinLength(1)
  wkt: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  schema?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  inputSrid?: number;
}
