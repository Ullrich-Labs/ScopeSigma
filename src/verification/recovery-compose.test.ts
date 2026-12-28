import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

// Explicit checks for this repository's block layout, not a general YAML parser.
// Compose rendering supplies the separate merged-configuration proof.
function section(text: string, name: string, indent: number): string {
  const lines = text.split("\n"), heading = `${" ".repeat(indent)}${name}:`;
  const starts = lines.flatMap((line, index) => line === heading ? [index] : []);
  expect(starts.length, `duplicate ${heading}`).toBeLessThanOrEqual(1);
  if (starts[0] === undefined) return "";
  const body = lines.slice(starts[0] + 1);
  const end = body.findIndex(line => line.trim() && !line.trimStart().startsWith("#") && line.search(/\S/) <= indent);
  return (end < 0 ? body : body.slice(0, end)).join("\n");
}
const content = (text: string) => text.split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
const service = (text: string, name: string) => section(section(text, "services", 0), name, 2);

it("gives only quality a dedicated bounded filesystem for the N9 disk-full tests", () => {
  const base = readFileSync("compose.yaml", "utf8");
  const quality = service(base, "quality");
  expect(content(quality)).toContain('profiles: ["tools"]');
  expect(content(section(quality, "environment", 4))).toContain("SCOPESIGMA_N9_TMPFS: /tmp/scopesigma-n9");
  expect(content(section(quality, "tmpfs", 4))).toEqual(["- /tmp/scopesigma-n9:size=64m,mode=1777"]);
  expect(quality).not.toMatch(/^\s{4}shm_size:/m);
  for (const override of ["compose.isolated.yaml", "compose.pilot.yaml"]) {
    expect(readFileSync(override, "utf8")).not.toMatch(/SCOPESIGMA_N9_TMPFS|scopesigma-n9|shm_size:/);
  }
});

it("wires quality recovery only in the isolated override, with a healthy disposable target", () => {
  const base = readFileSync("compose.yaml", "utf8"), pilot = readFileSync("compose.pilot.yaml", "utf8"), isolated = readFileSync("compose.isolated.yaml", "utf8");
  for (const compose of [base, pilot]) {
    const quality = service(compose, "quality");
    expect(quality).not.toMatch(/UNIT_(?:CLONE|SERIAL)_|RECOVERY_|recovery-postgres|recovery-test-postgres|<<:/);
    expect(compose).not.toContain("SCOPESIGMA_COMPOSE_PROJECT");
    expect(service(compose, "recovery-test-postgres")).toBe("");
  }
  const quality = service(isolated, "quality");
  expect(content(section(quality, "environment", 4))).toEqual([
    "UNIT_CLONE_DATABASE_ADMIN_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@unit-db-isolated-postgres:5432/postgres",
    "UNIT_CLONE_TEST_DATABASE_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@unit-db-isolated-postgres:5432/scopesigma_m2b_test",
    "UNIT_CLONE_APP_TEST_DATABASE_URL: postgresql://${APP_DB_USER:-scopesigma_app}:${APP_DB_PASSWORD:-scopesigma_app_local_only}@unit-db-isolated-postgres:5432/scopesigma_m2b_test",
    "UNIT_SERIAL_INTEGRITY_AUDIT_ADMIN_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@unit-integrity-audit-postgres:5432/postgres",
    "UNIT_SERIAL_INTEGRITY_AUDIT_GUARDS_ADMIN_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@unit-integrity-audit-guards-postgres:5432/postgres",
    "UNIT_SERIAL_WRITE_PROTOCOL_ADMIN_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@unit-write-protocol-postgres:5432/postgres",
    "SCOPESIGMA_COMPOSE_PROJECT: ${COMPOSE_PROJECT_NAME:?}",
    "RECOVERY_SOURCE_ADMIN_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@recovery-source-postgres:5432/postgres",
    "RECOVERY_TARGET_ADMIN_URL: postgresql://${POSTGRES_USER:-scopesigma}:${POSTGRES_PASSWORD:-scopesigma_local_only}@recovery-test-postgres:5432/postgres",
    "RECOVERY_APPLICATION_URL: postgresql://${APP_DB_USER:-scopesigma_app}:${APP_DB_PASSWORD:-scopesigma_app_local_only}@recovery-test-postgres:5432/postgres",
  ]);
  expect(content(section(quality, "depends_on", 4))).toEqual(["recovery-source-postgres:", "condition: service_healthy", "recovery-test-postgres:", "condition: service_healthy", "unit-db-isolated-postgres:", "condition: service_healthy", "unit-integrity-audit-postgres:", "condition: service_healthy", "unit-integrity-audit-guards-postgres:", "condition: service_healthy", "unit-write-protocol-postgres:", "condition: service_healthy"]);
  expect(content(section(service(base, "quality"), "depends_on", 4))).toEqual(["postgres:", "condition: service_healthy"]);

  const target = service(isolated, "recovery-test-postgres"), drill = service(base, "recovery-postgres");
  expect(content(target)).toContain('profiles: ["tools"]');
  const image = content(drill).find(line => line.startsWith("image: postgres:"));
  expect(image).toBeDefined();
  expect(content(target)).toContain(image);
  expect(content(section(target, "environment", 4))).toEqual([
    ...content(section(drill, "environment", 4)),
    "APP_DB_USER: ${APP_DB_USER:-scopesigma_app}",
    "APP_DB_PASSWORD: ${APP_DB_PASSWORD:-scopesigma_app_local_only}",
    "PURGE_DB_USER: ${PURGE_DB_USER:-scopesigma_purge}",
    "PURGE_DB_PASSWORD: ${PURGE_DB_PASSWORD:?}",
  ]);
  expect(content(section(target, "volumes", 4))).toEqual(["- type: tmpfs", "target: /var/lib/postgresql", "tmpfs:", "size: 1073741824"]);
  expect(target).not.toMatch(/^\s{4}ports:/m);
  expect(content(section(target, "healthcheck", 4))).toEqual(content(section(drill, "healthcheck", 4)));
  expect(content(target)).toContain('restart: "no"');
  // The isolated ownership label is the only change to the drill's persistent cluster.
  expect(content(service(isolated, "recovery-postgres"))).toEqual(["labels: *isolated-owner"]);
  expect(content(section(drill, "volumes", 4))).toEqual(["- scopesigma_recovery_postgres19_data:/var/lib/postgresql"]);
  expect(content(section(service(base, "recovery-operations"), "depends_on", 4))).toEqual(["recovery-postgres:", "condition: service_healthy"]);
});


it("keeps the serial DDL clusters and the recovery source disposable, tools-only and without published ports", () => {
  const isolated = readFileSync("compose.isolated.yaml", "utf8");
  const primary = service(isolated.replace(": &unit-serial-postgres", ":"), "unit-integrity-audit-postgres");
  expect(content(primary)).toContain('profiles: ["tools"]');
  expect(content(section(primary, "volumes", 4))).toEqual(["- type: tmpfs", "target: /var/lib/postgresql", "tmpfs:", "size: 1073741824"]);
  expect(primary).not.toMatch(/^\s{4}ports:/m);
  expect(content(primary)).toContain('restart: "no"');
  expect(content(primary).some(line => line.startsWith("image: postgres:19."))).toBe(true);
  expect(content(section(primary, "healthcheck", 4))).toEqual(content(section(service(isolated, "recovery-test-postgres"), "healthcheck", 4)));
  expect(content(service(isolated, "unit-db-isolated-postgres"))).toEqual([
    "<<: *unit-serial-postgres", 'command: ["postgres", "-c", "max_connections=120"]',
  ]);
  for (const name of ["unit-write-protocol-postgres", "unit-integrity-audit-guards-postgres", "recovery-source-postgres"]) {
    expect(content(service(isolated, name))).toEqual(["<<: *unit-serial-postgres"]);
  }
});
