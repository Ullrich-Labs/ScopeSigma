import { recordActivationDeferred } from "@/application/diagnostics";
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray, isNull, lte } from "drizzle-orm";
import type { ScopeSigmaDatabase } from "@/db/client";
import { users, userSessions } from "@/db/schema/core";
import { normalizeAccessAddress } from "@/shared/access-address";
import { newUuidV7 } from "@/shared/uuid";

export const sessionCookie = "__Host-scopesigma-session";
const idleMs = 4 * 60 * 60_000;
const absoluteMs = 12 * 60 * 60_000;
const refreshMs = 5 * 60_000;
const accessActivationBudgetMs = 3_000;

export function readAuthCookie(request: Request, name: string): string | undefined {
  const prefix = name + "=";
  const matches = (request.headers.get("cookie") ?? "").split(";").map(part => part.trim())
    .filter(part => part.startsWith(prefix));
  if (matches.length === 1) return matches[0]!.slice(prefix.length);
}

function tokenHash(token: string | undefined) {
  if (token && /^[\w-]{43}$/.test(token)) return createHash("sha256").update(token).digest();
}

export type EntraIdentity = {
  tenantId: string;
  objectId: string;
  name: string;
  email: string;
  emailSource: "email" | "upn";
  sid: string | null;
  upn?: string | null;
  guest?: boolean;
  invitationAddresses: readonly string[];
};

export async function startEntraSession(db: ScopeSigmaDatabase, identity: EntraIdentity): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const userId = await db.transaction(async tx => {
    const externalKey = `entra:${identity.tenantId}:${identity.objectId}`;
    const profile = {
      email: normalizeAccessAddress(identity.email) ?? identity.email, upn: identity.upn ?? null,
      emailSource: identity.emailSource, lastSignedInAt: now,
    };
    const [user] = await tx.insert(users).values({
      id: newUuidV7(), externalKey, name: identity.name,
      identitySource: "ENTRA", entraTenantId: identity.tenantId, entraObjectId: identity.objectId, ...profile,
    }).onConflictDoUpdate({ target: [users.entraTenantId, users.entraObjectId], set: profile })
      .returning({ id: users.id });
    await tx.insert(userSessions).values({
      id: newUuidV7(), userId: user!.id, tokenHash: tokenHash(token)!, entraSid: identity.sid,
      createdAt: now, lastSeenAt: now, absoluteExpiresAt: new Date(now.getTime() + absoluteMs),
    });
    return user!.id;
  });
  if (!identity.guest && identity.invitationAddresses.length > 0) {
    const deadline = performance.now() + accessActivationBudgetMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          const { activatePendingGrants } = await import("../project-access");
          await activatePendingGrants(db, { id: userId, tenantId: identity.tenantId },
            identity.invitationAddresses, deadline);
        })(),
        new Promise<void>(resolve => {
          timer = setTimeout(() => { recordActivationDeferred(); resolve(); }, accessActivationBudgetMs);
        }),
      ]);
    } catch {
      recordActivationDeferred();
    } finally {
      clearTimeout(timer);
    }
  }
  return token;
}

export async function verifiedSession(db: ScopeSigmaDatabase, token: string | undefined, tenantId: string, refresh = false) {
  const hash = tokenHash(token);
  if (!hash) return null;
  const now = new Date();
  const active = and(eq(userSessions.tokenHash, hash), isNull(userSessions.endedAt),
    gt(userSessions.absoluteExpiresAt, now), gt(userSessions.lastSeenAt, new Date(now.getTime() - idleMs)));
  const [session] = await db.select({ userId: users.id, name: users.name, lastSeenAt: userSessions.lastSeenAt })
    .from(userSessions).innerJoin(users, eq(userSessions.userId, users.id))
    .where(and(active, eq(users.identitySource, "ENTRA"), eq(users.entraTenantId, tenantId)));
  if (!session) return null;
  const refreshBefore = new Date(now.getTime() - refreshMs);
  if (refresh && session.lastSeenAt <= refreshBefore) {
    await db.update(userSessions).set({ lastSeenAt: now }).where(and(active, lte(userSessions.lastSeenAt, refreshBefore)));
  }
  return { userId: session.userId, name: session.name };
}

export async function endSession(db: ScopeSigmaDatabase, token: string | undefined) {
  const hash = tokenHash(token);
  if (!hash) return;
  await db.update(userSessions).set({ endedAt: new Date(), endReason: "SIGNED_OUT" })
    .where(and(eq(userSessions.tokenHash, hash), isNull(userSessions.endedAt)));
}

export async function endEntraSessions(db: ScopeSigmaDatabase, tenantId: string, sid: string) {
  await db.update(userSessions).set({ endedAt: new Date(), endReason: "FRONT_CHANNEL" })
    .where(and(eq(userSessions.entraSid, sid), isNull(userSessions.endedAt),
      inArray(userSessions.userId, db.select({ id: users.id }).from(users).where(eq(users.entraTenantId, tenantId)))));
}
