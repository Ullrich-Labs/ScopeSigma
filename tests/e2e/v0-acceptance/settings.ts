import { resolve } from "node:path";

export const widthName = process.env.V0_ACCEPTANCE_WIDTH ?? "1920x1080";
if (!["1920x1080", "1280x720"].includes(widthName)) throw new Error("V0_ACCEPTANCE_WIDTH must be 1920x1080 or 1280x720.");
const [width, height] = widthName.split("x").map(Number);
export const viewport = { width: width!, height: height! };
export const evidenceDirectory = resolve(process.env.V0_ACCEPTANCE_OUTPUT ?? `reports/private/v0-acceptance/${widthName}`);
// Playwright does not retain CLI grep in worker FullConfig/FullProject. Carry
// the selector solely for omitted-row evidence; it never enables a config/project.
const grep = process.argv.find(arg => arg.startsWith("--grep="));
const index = process.argv.indexOf("--grep");
if (grep) process.env.V0_ACCEPTANCE_GREP = grep.slice("--grep=".length);
else if (index >= 0) process.env.V0_ACCEPTANCE_GREP = process.argv[index + 1];
export const acceptanceGrep = process.env.V0_ACCEPTANCE_GREP ? new RegExp(process.env.V0_ACCEPTANCE_GREP) : null;
