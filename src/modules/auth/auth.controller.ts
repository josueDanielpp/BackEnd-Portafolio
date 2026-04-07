import { Body, Controller, Get, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  clearRefreshTokenCookie,
  extractRefreshTokenFromCookieHeader,
  setRefreshTokenCookie,
} from './auth.config';
import { AuthService } from './auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { Public } from './decorators/public.decorator';
import { LoginDto } from './dto/login.dto';
import type { AuthTokenPayload } from './interfaces/auth-token-payload.interface';
import { RegisterDto } from './dto/register.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('register')
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Public()
  @Post('login')
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) response: Response) {
    const result = await this.authService.login(dto);
    setRefreshTokenCookie(response, result.refreshToken);

    return {
      message: result.message,
      accessToken: result.accessToken,
      user: result.user,
    };
  }

  @Public()
  @Post('refresh')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const refreshToken = extractRefreshTokenFromCookieHeader(request.headers.cookie);
    const result = await this.authService.refresh(refreshToken);
    setRefreshTokenCookie(response, result.refreshToken);

    return {
      message: result.message,
      accessToken: result.accessToken,
      user: result.user,
    };
  }

  @Post('logout')
  async logout(
    @CurrentUser() user: AuthTokenPayload,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.authService.logout(user.sub, user.sid);
    clearRefreshTokenCookie(response);

    return {
      message: 'Sesion cerrada correctamente',
    };
  }

  @Get('me')
  me(@CurrentUser() user: AuthTokenPayload) {
    return this.authService.getProfile(user.sub);
  }
}
