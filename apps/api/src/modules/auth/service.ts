import { randomUUID } from 'node:crypto';
import { Types } from 'mongoose';
import type { LoginInput, MeDTO, MembershipDTO, RegisterInput } from '@bifrost/shared';
import { getConfig } from '../../config/env';
import {
  Membership,
  Organization,
  Session,
  User,
  type IMembership,
  type ISession,
} from '../../db/models';
import { conflict, forbidden, isDuplicateKeyError, notFound, unauthorized } from '../../lib/errors';
import { hashPassword, sha256Hex, verifyPassword } from '../../lib/crypto';
import { logger } from '../../lib/logger';
import { recordAudit } from '../audit/service';
import { createWithUniqueSlug, slugify } from '../orgs/slug';
import { newCsrfToken, newRefreshToken, signAccessToken } from './tokens';

/**
 * Account and session lifecycle: registration, login, refresh-token rotation with reuse
 * detection, logout and organisation switching.
 *
 * Design decisions:
 * - Refresh tokens are opaque and stored only as SHA-256 hashes. Every token descends from one
 *   sign-in "family"; each refresh rotates it. Presenting a token that was already rotated or
 *   revoked means a copy is in someone else's hands, so the entire family is revoked and the
 *   event is audited. For a few seconds after the rotation the old token still works: two tabs can
 *   renew at the same moment, and an answer can get lost on its way. Both would otherwise look
 *   like theft and sign an honest person out everywhere.
 * - Login never reveals whether an email is registered: unknown emails are verified against a
 *   dummy scrypt hash so both the message and the timing match a wrong password.
 * - The organisation a session works in is stored on the Session document. The next login
 *   resumes in the organisation of the user's most recent session (if still a member).
 * - The access token's `sid` claim is the session family id, which lets logout and
 *   organisation switching find the family even when the refresh cookie is not sent.
 */

export interface ClientInfo {
  userAgent: string | null;
  ip: string | null;
}

export interface IssuedTokens {
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
}

export interface AuthResult {
  tokens: IssuedTokens;
  me: MeDTO;
}

const INVALID_CREDENTIALS = 'Invalid email or password';

let dummyHash: Promise<string> | null = null;
/** A real scrypt hash of a random secret, computed once, so unknown emails cost the same as known ones. */
const getDummyHash = () => (dummyHash ??= hashPassword(randomUUID()));

const refreshExpiry = (from = new Date()) =>
  new Date(from.getTime() + getConfig().REFRESH_TOKEN_TTL_DAYS * 24 * 3600 * 1000);

/** Insert a session row for a fresh refresh token and return the plaintext token (never stored). */
async function createSession(
  userId: Types.ObjectId,
  organizationId: Types.ObjectId,
  familyId: string,
  client: ClientInfo,
): Promise<string> {
  const refreshToken = newRefreshToken();
  await Session.create({
    userId,
    organizationId,
    familyId,
    tokenHash: sha256Hex(refreshToken),
    expiresAt: refreshExpiry(),
    userAgent: client.userAgent,
    ip: client.ip,
  });
  return refreshToken;
}

function accessTokenFor(
  userId: Types.ObjectId,
  organizationId: Types.ObjectId,
  familyId: string,
): string {
  return signAccessToken({ sub: String(userId), org: String(organizationId), sid: familyId });
}

/** Revoke every still-active session of a family. Returns how many were revoked. */
export async function revokeFamily(familyId: string, reason: string): Promise<number> {
  const result = await Session.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: reason } },
  );
  return result.modifiedCount;
}

// ───────────────────────────── MeDTO ─────────────────────────────

export async function buildMe(
  userId: Types.ObjectId,
  activeOrganizationId: Types.ObjectId,
  csrfToken: string,
): Promise<MeDTO> {
  const [user, memberships] = await Promise.all([
    User.findById(userId).select('name email createdAt').lean(),
    Membership.find({ userId }).lean(),
  ]);
  if (!user) throw unauthorized();
  const orgs = await Organization.find({ _id: { $in: memberships.map((m) => m.organizationId) } })
    .select('name slug')
    .lean();
  const orgById = new Map(orgs.map((o) => [String(o._id), o]));
  const list: MembershipDTO[] = memberships
    .flatMap((m) => {
      const org = orgById.get(String(m.organizationId));
      return org
        ? [
            {
              organizationId: String(org._id),
              organizationName: org.name,
              organizationSlug: org.slug,
              role: m.role,
            },
          ]
        : [];
    })
    .sort(
      (a, b) =>
        a.organizationName.localeCompare(b.organizationName) ||
        a.organizationId.localeCompare(b.organizationId),
    );
  const active = list.find((m) => m.organizationId === String(activeOrganizationId));
  if (!active) throw unauthorized('You are no longer a member of the active organisation');
  return {
    user: {
      id: String(user._id),
      name: user.name,
      email: user.email,
      createdAt: new Date(user.createdAt).toISOString(),
    },
    memberships: list,
    activeOrganizationId: active.organizationId,
    role: active.role,
    csrfToken,
  };
}

// ───────────────────────────── register ─────────────────────────────

export async function registerAccount(
  input: RegisterInput,
  client: ClientInfo,
): Promise<AuthResult> {
  if (await User.exists({ email: input.email })) {
    throw conflict('An account with this email already exists. Sign in instead.');
  }
  let user;
  try {
    user = await User.create({
      name: input.name,
      email: input.email,
      passwordHash: await hashPassword(input.password),
    });
  } catch (err) {
    if (isDuplicateKeyError(err))
      throw conflict('An account with this email already exists. Sign in instead.');
    throw err;
  }

  let organizationId: Types.ObjectId;
  try {
    const org = await createWithUniqueSlug(
      slugify(input.organizationName, 'org'),
      async (slug) => Boolean(await Organization.exists({ slug })),
      (slug) => Organization.create({ name: input.organizationName, slug, createdBy: user._id }),
    );
    organizationId = org._id;
    await Membership.create({ organizationId, userId: user._id, role: 'owner' });
  } catch (err) {
    // No multi-document transactions (standalone MongoDB in development): compensate instead so
    // a failed registration never leaves an account without an organisation.
    await Promise.allSettled([
      User.deleteOne({ _id: user._id }),
      Organization.deleteMany({ createdBy: user._id }),
      Membership.deleteMany({ userId: user._id }),
    ]);
    throw err;
  }

  const familyId = randomUUID();
  const refreshToken = await createSession(user._id, organizationId, familyId, client);
  const tokens: IssuedTokens = {
    accessToken: accessTokenFor(user._id, organizationId, familyId),
    refreshToken,
    csrfToken: newCsrfToken(),
  };
  await recordAudit({
    organizationId,
    action: 'auth.register',
    actor: { type: 'user', id: String(user._id), name: user.name },
    target: { type: 'user', id: String(user._id) },
    metadata: { organizationName: input.organizationName },
    ip: client.ip,
  });
  return { tokens, me: await buildMe(user._id, organizationId, tokens.csrfToken) };
}

// ───────────────────────────── login ─────────────────────────────

/** The membership to resume in: the organisation of the latest session, else the oldest membership. */
async function pickActiveMembership(userId: Types.ObjectId): Promise<IMembership | null> {
  const memberships = await Membership.find({ userId }).sort({ createdAt: 1, _id: 1 }).lean();
  if (!memberships.length) return null;
  const byOrg = new Map(memberships.map((m) => [String(m.organizationId), m]));
  const recent = await Session.find({ userId })
    .sort({ createdAt: -1, _id: -1 })
    .limit(20)
    .select('organizationId')
    .lean();
  for (const s of recent) {
    const m = byOrg.get(String(s.organizationId));
    if (m) return m;
  }
  return memberships[0] ?? null;
}

export async function login(input: LoginInput, client: ClientInfo): Promise<AuthResult> {
  const user = await User.findOne({ email: input.email }).select('+passwordHash name email').lean();
  if (!user) {
    await verifyPassword(input.password, await getDummyHash());
    throw unauthorized(INVALID_CREDENTIALS);
  }
  if (!(await verifyPassword(input.password, user.passwordHash)))
    throw unauthorized(INVALID_CREDENTIALS);

  const membership = await pickActiveMembership(user._id);
  if (!membership)
    throw forbidden('This account is not a member of any organisation. Ask an admin to add you.');

  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  const familyId = randomUUID();
  const refreshToken = await createSession(user._id, membership.organizationId, familyId, client);
  const tokens: IssuedTokens = {
    accessToken: accessTokenFor(user._id, membership.organizationId, familyId),
    refreshToken,
    csrfToken: newCsrfToken(),
  };
  await recordAudit({
    organizationId: membership.organizationId,
    action: 'auth.login',
    actor: { type: 'user', id: String(user._id), name: user.name },
    target: { type: 'user', id: String(user._id) },
    metadata: {},
    ip: client.ip,
  });
  return { tokens, me: await buildMe(user._id, membership.organizationId, tokens.csrfToken) };
}

// ───────────────────────────── refresh ─────────────────────────────

/** How long a token that was just exchanged may be used again. */
const ROTATION_GRACE_MS = 20_000;

const isBeyondGrace = ({ rotatedAt }: Pick<ISession, 'rotatedAt'>, now: Date): boolean =>
  rotatedAt !== null && now.getTime() - rotatedAt.getTime() > ROTATION_GRACE_MS;

async function handleReuse(session: ISession, client: ClientInfo): Promise<never> {
  const revoked = await revokeFamily(session.familyId, 'reuse_detected');
  const user = await User.findById(session.userId).select('name').lean();
  await recordAudit({
    organizationId: session.organizationId,
    action: 'auth.refresh_reuse_detected',
    actor: { type: 'user', id: String(session.userId), name: user?.name ?? null },
    target: { type: 'session_family', id: session.familyId },
    metadata: {
      revokedSessions: revoked,
      tokenWasRotated: Boolean(session.rotatedAt),
      tokenWasRevoked: Boolean(session.revokedAt),
    },
    ip: client.ip,
  });
  logger.warn(
    { familyId: session.familyId, userId: String(session.userId) },
    'refresh token reuse detected',
  );
  throw unauthorized('This session is no longer valid. Please sign in again.');
}

/**
 * Rotate a refresh token. `existingCsrf` is kept when present so other open tabs that already
 * read the CSRF cookie keep working; it is not a secret worth rotating per refresh.
 */
export async function refreshSession(
  rawToken: string | undefined,
  client: ClientInfo,
  existingCsrf: string | null,
): Promise<AuthResult> {
  if (!rawToken) throw unauthorized('No refresh token');
  const session = await Session.findOne({ tokenHash: sha256Hex(rawToken) }).lean();
  if (!session) throw unauthorized('Session not found or expired');
  const now = new Date();
  if (session.revokedAt || isBeyondGrace(session, now)) return handleReuse(session, client);
  if (session.expiresAt.getTime() <= now.getTime())
    throw unauthorized('Session expired. Please sign in again.');

  // Keeps the time of the first use, so that using a token again does not extend the grace.
  await Session.updateOne({ _id: session._id, rotatedAt: null }, { $set: { rotatedAt: now } });

  const user = await User.findById(session.userId).select('_id').lean();
  if (!user) {
    await revokeFamily(session.familyId, 'user_deleted');
    throw unauthorized('Account no longer exists');
  }
  // Another tab may have switched the organisation since this token was exchanged.
  const { familyId } = session;
  const latest = await Session.findOne({ familyId, rotatedAt: null, revokedAt: null })
    .sort({ _id: -1 })
    .select('organizationId')
    .lean();
  const organizationId = latest?.organizationId ?? session.organizationId;
  // Re-check membership: removal from the session's organisation falls back to another one.
  const membership =
    (await Membership.findOne({ userId: user._id, organizationId }).lean()) ??
    (await Membership.findOne({ userId: user._id }).sort({ createdAt: 1, _id: 1 }).lean());
  if (!membership) {
    await revokeFamily(session.familyId, 'membership_removed');
    throw unauthorized('You are no longer a member of any organisation');
  }

  const refreshToken = await createSession(user._id, membership.organizationId, familyId, client);
  // Signing out (or a theft that was noticed) ends the sessions that exist at that moment. One that
  // is being created right then must not survive it.
  if (await Session.exists({ familyId, revokedAt: { $ne: null } })) {
    await revokeFamily(familyId, 'ended_during_refresh');
    throw unauthorized('This session has ended. Please sign in again.');
  }
  const tokens: IssuedTokens = {
    accessToken: accessTokenFor(user._id, membership.organizationId, familyId),
    refreshToken,
    csrfToken: existingCsrf ?? newCsrfToken(),
  };
  return { tokens, me: await buildMe(user._id, membership.organizationId, tokens.csrfToken) };
}

// ───────────────────────────── logout ─────────────────────────────

export interface LogoutInput {
  refreshToken: string | undefined;
  /** Claims of the access token, when it was still valid. */
  access: { userId: string; familyId: string } | null;
}

/** Revoke the caller's session family. Returns the session that was ended, for auditing. */
export async function logout(
  input: LogoutInput,
): Promise<Pick<ISession, 'userId' | 'organizationId' | 'familyId'> | null> {
  let session: Pick<ISession, 'userId' | 'organizationId' | 'familyId'> | null = null;
  if (input.refreshToken) {
    session = await Session.findOne({ tokenHash: sha256Hex(input.refreshToken) })
      .select('userId organizationId familyId')
      .lean();
  }
  if (!session && input.access?.familyId && Types.ObjectId.isValid(input.access.userId)) {
    session = await Session.findOne({
      familyId: input.access.familyId,
      userId: input.access.userId,
    })
      .select('userId organizationId familyId')
      .lean();
  }
  if (!session) return null;
  await revokeFamily(session.familyId, 'logout');
  return session;
}

// ───────────────────────────── switch organisation ─────────────────────────────

export interface SwitchOrgResult {
  accessToken: string;
  me: MeDTO;
}

export async function switchOrganization(
  user: { userId: Types.ObjectId; organizationId: Types.ObjectId },
  targetOrganizationId: string,
  familyId: string,
  csrfToken: string,
): Promise<SwitchOrgResult> {
  const target = new Types.ObjectId(targetOrganizationId);
  const membership = await Membership.findOne({
    userId: user.userId,
    organizationId: target,
  }).lean();
  // Not a member → 404, so the existence of other organisations is never confirmed.
  if (!membership) throw notFound('Organization');

  // Move the active sessions of this sign-in to the new organisation so refreshes stay there.
  await Session.updateMany(
    { familyId, userId: user.userId, rotatedAt: null, revokedAt: null },
    { $set: { organizationId: target } },
  );
  return {
    accessToken: accessTokenFor(user.userId, target, familyId),
    me: await buildMe(user.userId, target, csrfToken),
  };
}
