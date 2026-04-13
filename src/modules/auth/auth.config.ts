import type { Response } from 'express';
import type { StringValue } from 'ms';

const DEFAULT_ACCESS_TOKEN_EXPIRES_IN: StringValue = '15m';
const DEFAULT_REFRESH_TOKEN_EXPIRES_IN: StringValue = '7d';
const DEFAULT_REFRESH_COOKIE_NAME = 'refresh_token';

function getRequiredEnv(name: string, fallbackName?: string) {
  const value = process.env[name] ?? (fallbackName ? process.env[fallbackName] : undefined);

  if (!value) {
    throw new Error(`${name} is not defined`);
  }

  return value;
}

function parseDurationToMilliseconds(value: string) {
  const match = /^(\d+)(ms|s|m|h|d)$/.exec(value);

  if (!match) {
    throw new Error(`Invalid duration format: ${value}`);
  }

  const amount = Number.parseInt(match[1], 10);
  const unit = match[2];

  switch (unit) {
    case 'ms':
      return amount;
    case 's':
      return amount * 1000;
    case 'm':
      return amount * 60 * 1000;
    case 'h':
      return amount * 60 * 60 * 1000;
    case 'd':
      return amount * 24 * 60 * 60 * 1000;
    default:
      throw new Error(`Unsupported duration unit: ${unit}`);
  }
}

export function getAccessTokenSecret() {
  return getRequiredEnv('JWT_ACCESS_SECRET', 'JWT_SECRET');
}

export function getRefreshTokenSecret() {
  return getRequiredEnv('JWT_REFRESH_SECRET', 'JWT_SECRET');
}

export function getAccessTokenExpiresIn() {
  return (process.env.JWT_ACCESS_EXPIRES_IN ??
    DEFAULT_ACCESS_TOKEN_EXPIRES_IN) as StringValue;
}

export function getRefreshTokenExpiresIn() {
  return (process.env.JWT_REFRESH_EXPIRES_IN ??
    DEFAULT_REFRESH_TOKEN_EXPIRES_IN) as StringValue;
}

export function getRefreshTokenExpiresAt() {
  return new Date(Date.now() + parseDurationToMilliseconds(getRefreshTokenExpiresIn()));
}

export function getRefreshCookieName() {
  return process.env.AUTH_REFRESH_COOKIE_NAME ?? DEFAULT_REFRESH_COOKIE_NAME;
}

export function setRefreshTokenCookie(response: Response, refreshToken: string) {
  response.cookie(getRefreshCookieName(), refreshToken, {
    httpOnly: true,
    secure: process.env.AUTH_COOKIE_SECURE === 'true',
    sameSite: (process.env.AUTH_COOKIE_SAME_SITE as 'lax' | 'strict' | 'none' | undefined) ?? 'lax',
    maxAge: parseDurationToMilliseconds(getRefreshTokenExpiresIn()),
    path: '/',
  });
}

export function clearRefreshTokenCookie(response: Response) {
  response.clearCookie(getRefreshCookieName(), {
    httpOnly: true,
    secure: process.env.AUTH_COOKIE_SECURE === 'true',
    sameSite: (process.env.AUTH_COOKIE_SAME_SITE as 'lax' | 'strict' | 'none' | undefined) ?? 'lax',
    path: '/',
  });
}

export function extractRefreshTokenFromCookieHeader(cookieHeader: string | undefined) {
  if (!cookieHeader) {
    return null;
  }

  const cookieName = getRefreshCookieName();
  const cookies = cookieHeader.split(';');

  for (const cookie of cookies) {
    const [rawKey, ...rawValue] = cookie.trim().split('=');

    if (rawKey === cookieName) {
      return decodeURIComponent(rawValue.join('='));
    }
  }

  return null;
}
