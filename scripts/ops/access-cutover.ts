import { ApplicationError } from "@/application/errors";
import { parseArgs } from "node:util";
import { applyOwnerCutover, planAccessCutover, ProjectAccessGrantService } from "@/application/project-access";
import { accessCommand, AccessCommandRefused, runAccessCommand } from "./access-command";

await runAccessCommand(async args => {
  if (args.length < 2 || args.length > 3) {
    throw new AccessCommandRefused("Usage: access:cutover -- --admin-email <address> [--apply]");
  }
  let values;
  try { ({ values } = parseArgs({ args, options: { "admin-email": { type: "string" }, apply: { type: "boolean" } } })); }
  catch { throw new AccessCommandRefused("Usage: access:cutover -- --admin-email <address> [--apply]"); }
  const { db, recipient, tenantId, operator } = await accessCommand(values["admin-email"]);
  const plan = await planAccessCutover(db, recipient.id);
  console.log(`${values.apply ? "Applying cutover" : "Dry run"} for ${recipient.name}.`);
  console.log(plan.addAdmin ? "Will add a System admin grant." : "System admin grant already active.");
  console.log(`Projects to get an Owner: ${plan.ownerless.length}. Projects skipped: ${plan.skipped}.`);
  if (!values.apply) return;
  const actor = await operator();
  try {
    await new ProjectAccessGrantService(db).grantAdmin(recipient.id, actor, undefined, tenantId);
  } catch (error) {
    if (!(error instanceof ApplicationError) || error.code !== "GRANT_ALREADY_EXISTS") throw error;
  }
  const { added, failed } = await applyOwnerCutover(db, recipient.id, actor, plan.ownerless);
  console.log(`Owner grants added: ${added}.`);
  if (failed.length) {
    console.error(`Failed projects (rerun to retry): ${failed.join(", ")}`);
    process.exitCode = 1;
  }
  console.log(`Projects without an Owner: ${(await planAccessCutover(db, recipient.id)).ownerless.length}`);
});
