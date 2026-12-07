import crypto from 'node:crypto';
import { env } from '../../config/env.js';
import { AppError } from '../../shared/errors/AppError.js';
import { toSafeUser, User, type SafeUser } from '../users/user.model.js';
import { signAuthToken } from './cookie.js';

const b64url = (buf: Buffer): string => buf.toString('base64url');

export interface McidProfile {
  id: string;
  email: string;
  username: string;
}

// Step A: build the URL that sends the user to MCID, plus the secrets we must remember.
export function createLoginRequest(): { url: string; state: string; verifier: string } {
  const { clientId, authorizeUrl, redirectUri, scopes } = env.mcid;

  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());

  const url = new URL(authorizeUrl);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    // Add the Server ID here ONLY if Micro Club tells you which parameter name to use.
  }).toString();

  return { url: url.toString(), state, verifier };
}

// Step B: swap the one-time code for an access token.
export async function exchangeCode(code: string, verifier: string): Promise<string> {
  const { clientId, clientSecret, tokenUrl, redirectUri } = env.mcid;

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: clientId,
    code_verifier: verifier,
  });
  if (clientSecret) body.set('client_secret', clientSecret);

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  });
  if (!response.ok) throw AppError.unauthorized('MCID rejected the sign-in code');

  const data = (await response.json()) as { access_token?: unknown };
  if (typeof data.access_token !== 'string') throw AppError.unauthorized('MCID returned no access token');
  return data.access_token;
}

// Step C: ask MCID who the user is.
export async function fetchProfile(accessToken: string): Promise<McidProfile> {
  const response = await fetch(env.mcid.userInfoUrl, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!response.ok) throw AppError.unauthorized('Could not read your MCID profile');

  const raw = (await response.json()) as Record<string, unknown>;

  // TODO: rename these three fields to match what MCID really returns.
  const id = raw.id;
  const email = raw.email;
  const username = raw.username;

  if (typeof id !== 'string' || typeof email !== 'string' || typeof username !== 'string') {
    throw AppError.unauthorized('MCID profile is missing id, email or username');
  }
  return { id, email, username };
}

// Step D: find the matching user in our database, or create one.
export async function signInWithMcid(profile: McidProfile): Promise<{ user: SafeUser; token: string }> {
  let user = await User.findOne({ mcidId: profile.id });

  if (!user) {
    const email = profile.email.trim().toLowerCase();
    if (await User.exists({ email })) {
      throw AppError.conflict('An account with this email already exists. Sign in with your password.');
    }
    user = await User.create({
      mcidId: profile.id,
      email,
      username: profile.username.trim().slice(0, 30).padEnd(3, '_'),
    });
  }

  return { user: toSafeUser(user), token: signAuthToken(user.id) };
}