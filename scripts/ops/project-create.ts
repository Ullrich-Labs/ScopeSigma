import "dotenv/config";
import { z } from "zod";
import { ProjectService } from "@/application/project-service";
import { getDatabase, getDatabasePool } from "@/db/client";
import { argumentsForCommand } from "./command-arguments";
import { readCliActor } from "@/config/cli-actor";

const actor = readCliActor();
const options = z.object({ code: z.string().trim().min(1), name: z.string().trim().min(1), "request-id": z.string().uuid() }).strict().parse(argumentsForCommand(process.argv.slice(2), ["code", "name", "request-id"]));
try {
  const service = new ProjectService(getDatabase());
  const { userId } = await service.ensureLocalUser(actor);
  const result = await service.createProject({ code: options.code, name: options.name, requestId: options["request-id"], actor: { userId, assurance: "LOCAL_UNVERIFIED" } });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
} finally { await getDatabasePool().end(); }
