import { parseArgs } from "node:util";
import { ProjectAccessGrantService } from "@/application/project-access";
import { accessCommand, AccessCommandRefused, runAccessCommand } from "./access-command";

await runAccessCommand(async args => {
  const usage = "Usage: access:admin -- --grant|--revoke --email <address>";
  if (args.length < 2 || args.length > 3) throw new AccessCommandRefused(usage);
  let values;
  try { ({ values } = parseArgs({ args, options: {
    grant: { type: "boolean" }, revoke: { type: "boolean" }, email: { type: "string" },
  } })); } catch { throw new AccessCommandRefused(usage); }
  if (!!values.grant === !!values.revoke) throw new AccessCommandRefused(usage);
  const { db, recipient, tenantId, operator } = await accessCommand(values.email);
  const actor = await operator();
  const service = new ProjectAccessGrantService(db);
  if (values.grant) await service.grantAdmin(recipient.id, actor, undefined, tenantId);
  else await service.revokeAdmin(recipient.id, actor, undefined, tenantId);
  console.log(`System admin access ${values.grant ? "active" : "removed"} for ${recipient.name}.`);
});
