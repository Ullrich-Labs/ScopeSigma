import manifest from "./test-platforms.json" with { type: "json" };

type TestPlatform = Pick<NodeJS.Process, "platform" | "arch">;

function supports(requirement: string, host: TestPlatform) {
  return host.platform === "linux" && (requirement === "linux" || (requirement === "linux-x64" && host.arch === "x64"));
}

function notRun(file: string, requires: string, host: TestPlatform, cases?: string) {
  return { status: "NOT_RUN" as const, file, ...(cases === undefined ? {} : { cases }), requires, host: `${host.platform}/${host.arch}` };
}

export function platformFileSkips(host: TestPlatform = process) {
  return manifest.files.flatMap(({ file, class: classification, requires }) =>
    classification === "inherently-linux" && requires && !supports(requires, host) ? [notRun(file, requires, host)] : []);
}

export function reportPlatformSkip(record: ReturnType<typeof notRun>) {
  console.error(JSON.stringify(record));
}

// Mixed suites keep the portable cases active and use the manifest for the platform boundary.
export function platformCasesUnavailable(file: string, cases: string): boolean {
  const entry = manifest.files.find(row => row.file === file);
  if (entry?.class !== "rewrite" || !entry.requires) throw new Error(`Missing platform case classification for ${file}`);
  if (supports(entry.requires, process)) return false;
  reportPlatformSkip(notRun(file, entry.requires, process, cases));
  return true;
}
