import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { UsersService } from '../users/users.service';
import {
  getAccessTokenExpiresIn,
  getAccessTokenSecret,
  getRefreshTokenExpiresAt,
  getRefreshTokenExpiresIn,
  getRefreshTokenSecret,
} from './auth.config';
import { LoginDto } from './dto/login.dto';
import type { AuthTokenPayload } from './interfaces/auth-token-payload.interface';
import { RegisterDto } from './dto/register.dto';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const existingUser = await this.usersService.findByEmail(dto.email);

    if (existingUser) {
      throw new BadRequestException('El correo ya existe');
    }

    const hashedPassword = await bcrypt.hash(dto.password, 10);

    const user = await this.usersService.create({
      email: dto.email,
      password: hashedPassword,
      name: dto.name,
    });

    return {
      message: 'Usuario creado correctamente',
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    };
  }

  async login(dto: LoginDto) {
    const user = await this.usersService.findByEmail(dto.email);

    if (!user) {
      throw new UnauthorizedException('Las credenciales no son correctas');
    }

    const isPasswordValid = await bcrypt.compare(dto.password, user.password);

    if (!isPasswordValid) {
      throw new UnauthorizedException('Las credenciales no son correctas');
    }

    const tokens = await this.createSessionTokens({
      userId: user.id,
      email: user.email,
      role: user.role,
    });

    return {
      message: 'Inicio de sesion exitoso',
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    };
  }

  async refresh(refreshToken: string | null) {
    if (!refreshToken) {
      throw new UnauthorizedException('Refresh token no proporcionado');
    }

    let payload: AuthTokenPayload;

    try {
      payload = await this.jwtService.verifyAsync<AuthTokenPayload>(refreshToken, {
        secret: getRefreshTokenSecret(),
      });
    } catch {
      throw new UnauthorizedException('Refresh token invalido o expirado');
    }

    if (payload.type !== 'refresh') {
      throw new UnauthorizedException('Tipo de token invalido');
    }

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      include: { user: true },
    });

    if (!session || session.userId !== payload.sub || session.revokedAt) {
      throw new UnauthorizedException('Sesion invalida');
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      throw new UnauthorizedException('La sesion ha expirado');
    }

    const refreshTokenMatches = await bcrypt.compare(
      refreshToken,
      session.refreshTokenHash,
    );

    if (!refreshTokenMatches) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: {
          revokedAt: new Date(),
        },
      });

      throw new ForbiddenException('Refresh token invalido');
    }

    const tokens = await this.createSignedTokens({
      sessionId: session.id,
      userId: session.user.id,
      email: session.user.email,
      role: session.user.role,
    });

    await this.prisma.session.update({
      where: { id: session.id },
      data: {
        refreshTokenHash: await bcrypt.hash(tokens.refreshToken, 10),
        expiresAt: getRefreshTokenExpiresAt(),
      },
    });

    return {
      message: 'Token renovado correctamente',
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        role: session.user.role,
      },
    };
  }

  async logout(userId: number, sessionId: string) {
    await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });
  }

  async getProfile(userId: number) {
    const user = await this.usersService.findById(userId);

    if (!user) {
      throw new UnauthorizedException('Usuario no encontrado');
    }

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
    };
  }

  private async createSessionTokens(params: {
    userId: number;
    email: string;
    role: Role;
  }) {
    const sessionId = randomUUID();
    const tokens = await this.createSignedTokens({
      sessionId,
      userId: params.userId,
      email: params.email,
      role: params.role,
    });

    await this.prisma.session.create({
      data: {
        id: sessionId,
        userId: params.userId,
        refreshTokenHash: await bcrypt.hash(tokens.refreshToken, 10),
        expiresAt: getRefreshTokenExpiresAt(),
      },
    });

    return tokens;
  }

  private async createSignedTokens(params: {
    sessionId: string;
    userId: number;
    email: string;
    role: Role;
  }) {
    const accessPayload: AuthTokenPayload = {
      sub: params.userId,
      email: params.email,
      role: params.role,
      sid: params.sessionId,
      type: 'access',
    };

    const refreshPayload: AuthTokenPayload = {
      ...accessPayload,
      type: 'refresh',
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: getAccessTokenSecret(),
        expiresIn: getAccessTokenExpiresIn(),
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: getRefreshTokenSecret(),
        expiresIn: getRefreshTokenExpiresIn(),
      }),
    ]);

    return {
      accessToken,
      refreshToken,
    };
  }
}
