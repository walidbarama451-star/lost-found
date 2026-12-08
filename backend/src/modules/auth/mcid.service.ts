import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { AppError } from '../../shared/errors/AppError.js';
import { toSafeUser, User, type SafeUser } from '../users/user.model.js';
import { signAuthToken } from './cookie.js';

const b64url = (buf: Buffer): string => buf.toString('base64url');

export interface McidMember {
  id: string;
  username: string;
  globalName?: string;
  displayName?: string;
  preferredName?: string;
  avatar?: string;
  email?: string;
  isClubMember: boolean;
  joinedAt?: string;
}

export interface McidTokenResponse {
  token: string;
  refreshToken: string;
  expiresAt: string;
  member: McidMember;
  roles: Array<{
    roleId: string;
    roleName: string;
    roleColor: string;
    rolePosition: number;
  }>;
}

// Step A: build the URL that sends the user to MCID, plus the secrets we must remember.
export function createLoginRequest(): { url: string; state: string } {
  const { clientId, authorizeUrl, redirectUri, serverId } = env.mcid;

  const state = b64url(crypto.randomBytes(24));

  const url = new URL(authorizeUrl);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    server_id: serverId,
    state,
  }).toString();

  return { url: url.toString(), state };
}

// Step B: swap the one-time code for an access token (includes member profile).
export async function exchangeCode(code: string): Promise<McidTokenResponse> {
  const { clientId, apiKey, tokenUrl, redirectUri } = env.mcid;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (apiKey) headers['X-API-Key'] = apiKey;

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      clientId,
      code,
      redirectUri,
    }),
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    const raw = await response.text().catch(() => '');
    console.error(`[mcid] token exchange failed: HTTP ${response.status} ${raw}`);
    if (response.status === 401 && !apiKey) {
      console.error('[mcid] MCID rejected the request and no MCID_API_KEY is set.');
    }
    let message = 'MCID rejected the sign-in code';
    try {
      const parsed = JSON.parse(raw) as { message?: string; error_description?: string };
      message = parsed.message || parsed.error_description || message;
    } catch { /* body was not JSON */ }
    throw AppError.unauthorized(message);
  }

  const data = (await response.json()) as McidTokenResponse;

  if (!data.member || typeof data.member.id !== 'string') {
    throw AppError.unauthorized('MCID token response is missing member information');
  }

  return data;
}

// Step C: find the matching user in our database, or create one.
export async function signInWithMcid(
  member: McidMember,
  mcidTokens?: { accessToken: string; refreshToken: string; expiresAt: string }
): Promise<{ user: SafeUser; token: string }> {
  // D4: Only allow Micro Club server members
  if (!member.isClubMember) {
    throw AppError.forbidden('Only Micro Club members can sign in');
  }

  // Email may be empty per MCID docs - use a placeholder if needed
  const email = member.email?.trim().toLowerCase() ?? `mcid-${member.id}@placeholder.local`;

  let user = await User.findOne({ mcidId: member.id });

  if (!user) {
    // Check if email already exists (for password accounts)
    if (await User.exists({ email })) {
      throw AppError.conflict('An account with this email already exists. Sign in with your password.');
    }

    // Use preferredName > displayName > globalName > username, trim to 30, pad to 3
    const rawUsername =
      member.preferredName?.trim() ||
      member.displayName?.trim() ||
      member.globalName?.trim() ||
      member.username?.trim() ||
      `mcid-${member.id.slice(0, 8)}`;

    user = await User.create({
      mcidId: member.id,
      email,
      username: rawUsername.slice(0, 30).padEnd(3, '_'),
      mcidAccessToken: mcidTokens?.accessToken,
      mcidRefreshToken: mcidTokens?.refreshToken,
      mcidTokenExpiresAt: mcidTokens?.expiresAt,
    });
  } else if (mcidTokens) {
    // Update tokens on subsequent logins
    user.mcidAccessToken = mcidTokens.accessToken;
    user.mcidRefreshToken = mcidTokens.refreshToken;
    user.mcidTokenExpiresAt = mcidTokens.expiresAt;
    await user.save();
  }

  return { user: toSafeUser(user), token: signAuthToken(user.id) };
}