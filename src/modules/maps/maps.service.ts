import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateMapDto } from './dto/create-map.dto';

@Injectable()
export class MapsService {
  constructor(private readonly prisma: PrismaService) {}

  create(dto: CreateMapDto) {
    if (dto.layers.length !== dto.layerAliases.length) {
      throw new BadRequestException(
        'layers y layerAliases deben tener la misma cantidad de elementos',
      );
    }

    return this.prisma.map.create({
      data: {
        name: dto.name,
        layers: dto.layers,
        layerAliases: dto.layerAliases,
        style: dto.style,
      },
    });
  }

  findAll() {
    return this.prisma.map.findMany({
      orderBy: {
        id: 'desc',
      },
    });
  }

  async findOne(id: number) {
    const map = await this.prisma.map.findUnique({
      where: { id },
    });

    if (!map) {
      throw new NotFoundException('Mapa no encontrado');
    }

    return map;
  }

  async findSld(id: number) {
    const map = await this.prisma.map.findUnique({
      where: { id },
      select: {
        style: true,
      },
    });

    if (!map) {
      throw new NotFoundException('Mapa no encontrado');
    }

    return map.style;
  }
}
