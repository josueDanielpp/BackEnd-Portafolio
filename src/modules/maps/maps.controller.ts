import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { CreateMapDto } from './dto/create-map.dto';
import { MapsService } from './maps.service';

@Controller('maps')
export class MapsController {
  constructor(private readonly mapsService: MapsService) {}

  @Post()
  create(@Body() dto: CreateMapDto) {
    return this.mapsService.create(dto);
  }

  @Get()
  findAll() {
    return this.mapsService.findAll();
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.mapsService.findOne(id);
  }

  @Get(':id/sld')
  async findSld(
    @Param('id', ParseIntPipe) id: number,
    @Res() response: Response,
  ) {
    const sld = await this.mapsService.findSld(id);

    response.type('application/xml');
    response.send(sld);
  }
}
