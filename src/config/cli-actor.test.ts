import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { readCliActor } from "./cli-actor";

const execute = promisify(execFile);

it("uses the explicitly supplied trimmed CLI actor", () => {
  expect(readCliActor({ LOCAL_ACTOR_ID: " operator-1 ", LOCAL_ACTOR_NAME: " Named operator " }))
    .toEqual({ externalKey: "operator-1", name: "Named operator" });
});

it("rejects out-of-bounds CLI actors without echoing supplied values", () => {
  for (const actor of [{ LOCAL_ACTOR_ID: "x".repeat(201), LOCAL_ACTOR_NAME: "Operator" }, { LOCAL_ACTOR_ID: "operator", LOCAL_ACTOR_NAME: "x".repeat(301) }]) {
    expect(() => readCliActor(actor)).toThrow("Set LOCAL_ACTOR_ID");
  }
});

it("requires each CLI actor field to be present and non-blank", () => {
  for (const actor of [
    { LOCAL_ACTOR_NAME: "Named operator" },
    { LOCAL_ACTOR_ID: "operator-1" },
    { LOCAL_ACTOR_ID: "  ", LOCAL_ACTOR_NAME: "Named operator" },
    { LOCAL_ACTOR_ID: "operator-1", LOCAL_ACTOR_NAME: "  " },
  ]) {
    expect(() => readCliActor(actor)).toThrow("Both must be non-blank; no default actor is used.");
  }
});

it("project-create reports missing attribution before validating command options", async () => {
  await expect(execute(process.execPath, ["--import", "tsx", "scripts/ops/project-create.ts"], {
    env: { ...process.env, LOCAL_ACTOR_ID: undefined, LOCAL_ACTOR_NAME: undefined, DATABASE_URL: "", DOTENV_CONFIG_PATH: "/tmp/scopesigma-no-cli-env" },
    timeout: 10_000,
  })).rejects.toMatchObject({ code: 1, stdout: "", stderr: expect.stringContaining("Both must be non-blank; no default actor is used.") });
});
