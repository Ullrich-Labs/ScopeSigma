import "dotenv/config";
import { resolveAccessRecipient } from "@/application/project-access";
import { ProjectService } from "@/application/project-service";
import { readCliActor } from "@/config/cli-actor";
import { readSignInConfiguration } from "@/config/sign-in";
import { getDatabase, getDatabasePool } from "@/db/client";
import { normalizeAccessAddress } from "@/shared/access-address";

export class AccessCommandRefused extends Error {}

export async function accessCommand(addressInput: string | undefined) {
  if (process.env.SCOPESIGMA_SIGN_IN === "unprotected-local") {
    throw new AccessCommandRefused("Sign-in mode is unprotected-local; nothing to cut over.");
  }
  let settings: ReturnType<typeof readSignInConfiguration>;
  let cliActor: ReturnType<typeof readCliActor>;
  try {
    settings = readSignInConfiguration();
    if (settings.mode !== "entra") throw new Error("Sign-in mode is unprotected-local; nothing to cut over.");
    cliActor = readCliActor();
  } catch (error) {
    throw new AccessCommandRefused(error instanceof Error ? error.message : "Check Entra configuration and operator attribution.");
  }
  const address = normalizeAccessAddress(addressInput ?? "");
  if (!address) throw new AccessCommandRefused("Enter one email address or UPN.");
  const db = getDatabase();
  const recipient = await resolveAccessRecipient(db, settings.tenantId, address).catch(error => {
    if (error instanceof Error && "code" in error && error.code === "AMBIGUOUS_RECIPIENT") {
      throw new AccessCommandRefused("This address matches more than one account in this tenant.");
    }
    throw error;
  });
  if (!recipient) throw new AccessCommandRefused(`Sign in once as ${address}, then rerun.`);
  return { db, recipient, tenantId: settings.tenantId, operator: async () => ({
    ...await new ProjectService(db).ensureLocalUser(cliActor), assurance: "LOCAL_UNVERIFIED" as const,
  }) };
}

export async function runAccessCommand(command: (args: string[]) => Promise<void>) {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  try {
    await command(args);
  } catch (error) {
    const refusal = error instanceof AccessCommandRefused;
    console.error(refusal ? error.message : "Access command failed. Check database access and rerun.");
    process.exitCode = refusal ? 2 : 1;
  } finally {
    // The command can refuse before database configuration is read.
    try { await getDatabasePool().end(); } catch { /* No connection to close. */ }
  }
}
