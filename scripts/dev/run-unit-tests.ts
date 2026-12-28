import { runUnitTestsCli } from "./unit-test-runner";

process.exitCode = await runUnitTestsCli(process.argv.slice(2));
