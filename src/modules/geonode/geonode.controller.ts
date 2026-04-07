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
import { SpatialFilterDto } from './dto/spatial-filter.dto';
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

  @Post('municipios/establecimientos')
  countEstablishmentsByMunicipalityWithOptionalFilter(
    @Body() dto?: SpatialFilterDto,
  ) {
    return this.geonodeService.countEstablishmentsByMunicipalityFiltered(dto ?? {});
  }

  @Post('municipios/establecimientos/filter')
  countEstablishmentsByMunicipalityFiltered(@Body() dto: SpatialFilterDto) {
    return this.geonodeService.countEstablishmentsByMunicipalityFiltered(dto);
  }

  @Get('scian/establecimientos')
  countEstablishmentsByScian(@Query('schema') schema?: string) {
    return this.geonodeService.countEstablishmentsByScian(schema);
  }

  @Post('scian/establecimientos')
  countEstablishmentsByScianWithOptionalFilter(@Body() dto?: SpatialFilterDto) {
    return this.geonodeService.countEstablishmentsByScianFiltered(dto ?? {});
  }

  @Post('scian/establecimientos/filter')
  countEstablishmentsByScianFiltered(@Body() dto: SpatialFilterDto) {
    return this.geonodeService.countEstablishmentsByScianFiltered(dto);
  }

  @Get('eje-vial/establecimientos')
  countEstablishmentsByStreet(@Query('schema') schema?: string) {
    return this.geonodeService.countEstablishmentsByStreet(schema);
  }

  @Post('eje-vial/establecimientos')
  countEstablishmentsByStreetWithOptionalFilter(@Body() dto?: SpatialFilterDto) {
    return this.geonodeService.countEstablishmentsByStreetFiltered(dto ?? {});
  }

  @Post('eje-vial/establecimientos/filter')
  countEstablishmentsByStreetFiltered(@Body() dto: SpatialFilterDto) {
    return this.geonodeService.countEstablishmentsByStreetFiltered(dto);
  }

  @Get('kpis')
  getKpis(@Query('schema') schema?: string) {
    return this.geonodeService.getKpis(schema);
  }

  @Post('kpis')
  getKpisWithOptionalFilter(@Body() dto?: SpatialFilterDto) {
    return this.geonodeService.getKpisFiltered(dto ?? {});
  }

  @Post('kpis/filter')
  getKpisFiltered(@Body() dto: SpatialFilterDto) {
    return this.geonodeService.getKpisFiltered(dto);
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
