import { IsOptional, IsString, MinLength } from 'class-validator';

export class ImportExcelDto {
  @IsString()
  @MinLength(1)
  tableName: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  schema?: string;

  @IsOptional()
  @IsString()
  replaceExisting?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  sheetName?: string;
}
