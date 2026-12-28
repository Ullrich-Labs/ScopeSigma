export function argumentsForCommand(argv: string[], allowed: string[]) {
  const result: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index]!;
    const value = argv[index + 1];
    if (!flag.startsWith("--") || !allowed.includes(flag.slice(2)) || value === undefined || value.startsWith("--") || result[flag.slice(2)] !== undefined) throw new Error(`Unsupported, missing, or duplicate argument: ${flag}.`);
    result[flag.slice(2)] = value;
  }
  return result;
}
