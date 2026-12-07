import type { CookieOptions, Request, Response } from 'express';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../shared/utils/asyncHandler.js';
import { created, ok } from '../../shared/utils/response.js';
import { clearAuthCookie, setAuthCookie } from './cookie.js';
import { loginUser, registerUser } from './auth.service.js';
import { createLoginRequest, exchangeCode, signInWithMcid, type McidTokenResponse } from './mcid.service.js';
import type { LoginInput, RegisterInput } from './auth.schema.js';

const MCID_COOKIE = 'mcid_oauth';

const mcidCookieOptions = (): CookieOptions => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: env.isProduction,
  path: '/',
});

export const register = asyncHandler(async (req: Request, res: Response) => {
  const { user, token } = await registerUser(req.body as RegisterInput);
  setAuthCookie(res, token);
  created(res, { user }, 'Account created');
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { user, token } = await loginUser(req.body as LoginInput);
  setAuthCookie(res, token);
  ok(res, { user }, 'Signed in');
});

export const logout = asyncHandler(async (_req: Request, res: Response) => {
  clearAuthCookie(res);
  ok(res, null, 'Signed out');
});

export const mcidStart = asyncHandler(async (_req: Request, res: Response) => {
  if (!env.mcidConfigured) {
    res.redirect(`${env.clientUrl}/login?error=mcid_not_configured`);
    return;
  }
  const { url, state } = createLoginRequest();
  res.cookie(MCID_COOKIE, state, { ...mcidCookieOptions(), maxAge: 10 * 60 * 1000 });
  res.redirect(url);
});

export const mcidCallback = asyncHandler(async (req: Request, res: Response) => {
  const saved: unknown = req.cookies?.[MCID_COOKIE];
  res.clearCookie(MCID_COOKIE, mcidCookieOptions());

  const state = typeof saved === 'string' ? saved : undefined;
  const { code, state: returnedState, error, error_description } = req.query;
  const fail = (reason: string): void => res.redirect(`${env.clientUrl}/login?error=${reason}`);

  // Handle MCID OAuth errors (invalid_client, invalid_redirect_uri, access_denied, insufficient_roles, login_required)
  if (error) {
    console.error('[mcid] OAuth error:', error, error_description);
    fail('mcid_failed');
    return;
  }

  if (typeof code !== 'string' || !state || returnedState !== state) {
    fail('mcid_failed');
    return;
  }

  try {
    const tokenResponse = await exchangeCode(code);
    const { token } = await signInWithMcid(tokenResponse.member, {
      accessToken: tokenResponse.token,
      refreshToken: tokenResponse.refreshToken,
      expiresAt: tokenResponse.expiresAt,
    });
    setAuthCookie(res, token);
    res.redirect(`${env.clientUrl}/dashboard`);
  } catch (err) {
    console.error('[mcid] sign-in failed:', err instanceof Error ? err.message : err);
    fail('mcid_failed');
  }
});