// The live Compose project prefix for tests (#725). The deploy library is its one source; tests never
// repeat it as a literal, so the public-snapshot builder's host substitution leaves test files (and the
// review digests that pin them) unchanged while the guards they exercise still see the substituted value.
// The built-in module, not the import: suites that mock node:fs (verify.test.ts) still read the real file.
const { readFileSync } = process.getBuiltinModule("node:fs");
const deployLibrary = readFileSync("scripts/ops/deploy/lib.sh", "utf8");
const declared = /^DEPLOY_PRODUCTION_IMAGE_PREFIX=([a-z0-9][a-z0-9-]*)$/m.exec(deployLibrary)?.[1];
if (!declared) throw new Error("scripts/ops/deploy/lib.sh must declare DEPLOY_PRODUCTION_IMAGE_PREFIX");

/** Live Compose project and image prefix (`<prefix>-main`, `<prefix>-pilot:dell`, ...). */
export const LIVE_PROJECT_PREFIX: string = declared;
/** Pre-cutover rollback prefix the guards still refuse; equal to the live prefix once substituted. */
export const PRE_CUTOVER_PROJECT_PREFIX: string = declared.replace(/sigma$/, "delta");
/** The live Compose project name. */
export const LIVE_PROJECT = `${LIVE_PROJECT_PREFIX}-main`;
