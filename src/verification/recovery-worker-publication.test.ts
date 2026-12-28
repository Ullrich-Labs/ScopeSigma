import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { publishRecoveryWorker } from "../../scripts/dev/recovery-worker-publication";

async function artifact(directory: string, source = "source-a", emitted = "worker-a") {
  await mkdir(path.join(directory, "nested"), { recursive: true });
  await writeFile(path.join(directory, "sources.json"), source);
  await writeFile(path.join(directory, "nested/worker.js"), emitted);
}

it("leaves the published directory and readers' files untouched for an identical rebuild", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "worker-publication-"));
  const output = path.join(root, "published"), staging = path.join(root, "staging");
  try {
    await artifact(output); await artifact(staging);
    const directory = await stat(output), worker = await stat(path.join(output, "nested/worker.js"));
    await publishRecoveryWorker(staging, output);
    expect((await stat(output)).ino).toBe(directory.ino);
    expect((await stat(path.join(output, "nested/worker.js"))).ino).toBe(worker.ino);
    expect(await readFile(path.join(output, "nested/worker.js"), "utf8")).toBe("worker-a");
    await expect(stat(staging)).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([
  { source: "source-b", emitted: "worker-b", reason: "changed sources" },
  { source: "source-a", emitted: "different emitted bytes", reason: "changed emitted file with the same sources.json" },
])("republishes $reason", async ({ source, emitted }) => {
  const root = await mkdtemp(path.join(tmpdir(), "worker-republication-"));
  const output = path.join(root, "published"), staging = path.join(root, "staging");
  try {
    await artifact(output); await artifact(staging, source, emitted);
    const previous = await stat(output), candidate = await stat(staging);
    await publishRecoveryWorker(staging, output);
    expect((await stat(output)).ino).toBe(candidate.ino);
    expect((await stat(output)).ino).not.toBe(previous.ino);
    expect(await readFile(path.join(output, "sources.json"), "utf8")).toBe(source);
    expect(await readFile(path.join(output, "nested/worker.js"), "utf8")).toBe(emitted);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("publishes the first artifact and compares the complete emitted tree on rebuild", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "worker-first-publication-"));
  const output = path.join(root, "published");
  try {
    for (const extra of [false, true, false]) {
      const staging = path.join(root, "staging");
      await artifact(staging);
      if (extra) await writeFile(path.join(staging, "extra.js"), "new emitted file");
      const candidate = await stat(staging);
      await publishRecoveryWorker(staging, output);
      expect((await stat(output)).ino).toBe(candidate.ino);
      if (extra) expect(await readFile(path.join(output, "extra.js"), "utf8")).toBe("new emitted file");
      else await expect(stat(path.join(output, "extra.js"))).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
