// N4: garbled bytes and hostile files through the Import project preview route never give HTTP 500.
import { describe, expect, it } from "vitest";
import type { ScopeSigmaDatabase } from "@/db/client";
import { transferFixture } from "@/domain/project-transfer/fixtures";
import { mutateBytes, mutateText, seededRandom } from "@/shared/testing/seeded-random";
import { newUuidV7 } from "@/shared/uuid";
import { handleProjectImport } from "./project-import-http";

const headers = { "content-type": "application/json", "X-ScopeSigma-Actor-Key": newUuidV7(), "X-ScopeSigma-Actor-Name": "Fuzz%20tester" };
// Preview only reads existing project codes; this stand-in keeps the route pure.
const database = () => ({ select: () => ({ from: async () => [] }) }) as unknown as ScopeSigmaDatabase;
const send = (body: Uint8Array) => handleProjectImport(database, new Request("http://localhost/api/projects/import/preview", {
  method: "POST", headers: { ...headers, "content-length": String(body.byteLength) }, body: body as BodyInit }), "preview");
const envelope = (content: string) => new TextEncoder().encode(JSON.stringify({ content }));

async function expectHandled(body: Uint8Array) {
  const response = await send(body);
  expect(response.status, await response.clone().text()).not.toBe(500);
  expect([200, 400, 409, 413, 415, 422]).toContain(response.status);
  return response;
}

describe("project import preview route fuzz (N4)", { timeout: 30_000 }, () => {
  it("answers 4xx for garbled request bytes, invalid UTF-8, BOMs and wrong envelope types", async () => {
    const random = seededRandom(0x5eed_2004);
    const valid = envelope(JSON.stringify(transferFixture()));
    // A UTF-8 BOM before the request envelope is consumed by the decoder; the file content is unchanged.
    expect((await expectHandled(Uint8Array.from([0xef, 0xbb, 0xbf, ...valid]))).status).toBe(200);
    for (const body of [new Uint8Array(), Uint8Array.from([0xc3, 0x28]), Uint8Array.from([0xed, 0xa0, 0x80]), Uint8Array.from([0xf4, 0x90, 0x80, 0x80]),
      new TextEncoder().encode("null"), new TextEncoder().encode("[]"), new TextEncoder().encode('{"content":5}'), new TextEncoder().encode('{"content":"{}","extra":1}')]) {
      expect((await expectHandled(body)).status).not.toBe(200);
    }
    // The browser builds the envelope with JSON.stringify; a duplicate envelope member resolves like
    // JSON.parse (last wins) and its file content is then analysed normally (not a file-level coercion).
    await expectHandled(new TextEncoder().encode('{"content":"x","content":"y"}'));
    for (let i = 0; i < 150; i++) await expectHandled(mutateBytes(random, valid));
  });

  it("previews corrupted file contents inside a valid envelope as 200 with E-codes or a 4xx refusal", async () => {
    const random = seededRandom(0x5eed_3004);
    const source = JSON.stringify(transferFixture(), null, 2);
    for (let i = 0; i < 150; i++) {
      const response = await expectHandled(envelope(mutateText(random, source, ["{", "}", "\"", "\\", ",", ":", "\ud800", "\u0000", "1e999", "x"])));
      if (response.status === 200) {
        const preview = await response.json() as { errors: { rule: string }[] };
        for (const issue of preview.errors) expect(issue.rule).toMatch(/^E\d+$/);
      }
    }
  });
});
