import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ImportExcelDto } from './dto/import-excel.dto';
import { IdentifyDto } from './dto/identify.dto';
import { GeonodeService } from './geonode.service';

@Controller('geonode')
export class GeonodeController {
  constructor(private readonly geonodeService: GeonodeService) {}

  @Get('health')
  health() {
    return this.geonodeService.health();
  }

  @Get('tables')
  listTables(@Query('schema') schema?: string) {
    return this.geonodeService.listTables(schema);
  }

  @Get('municipios/establecimientos')
  countEstablishmentsByMunicipality(@Query('schema') schema?: string) {
    return this.geonodeService.countEstablishmentsByMunicipality(schema);
  }

  @Get('scian/establecimientos')
  countEstablishmentsByScian(@Query('schema') schema?: string) {
    return this.geonodeService.countEstablishmentsByScian(schema);
  }

  @Get('eje-vial/establecimientos')
  countEstablishmentsByStreet(@Query('schema') schema?: string) {
    return this.geonodeService.countEstablishmentsByStreet(schema);
  }

  @Post('identify')
  identify(@Body() dto: IdentifyDto) {
    return this.geonodeService.identify(dto);
  }

  @Post('import-excel')
  @UseInterceptors(FileInterceptor('file'))
  importExcel(
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
    @Body() dto: ImportExcelDto,
  ) {
    return this.geonodeService.importExcel(file, dto);
  }
}
