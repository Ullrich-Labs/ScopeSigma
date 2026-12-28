const MACHINE_SEPARATOR = / [-–] /;

/** Splits a name such as `M1 - Assembly` into its machine and short phase label. */
export function machineGroup(name: string): { machine: string | null; shortLabel: string } {
  const match = MACHINE_SEPARATOR.exec(name);
  if (!match || match.index === 0) return { machine: null, shortLabel: name };
  const shortLabel = name.slice(match.index + match[0].length).trim();
  return shortLabel ? { machine: name.slice(0, match.index).trim(), shortLabel } : { machine: null, shortLabel: name };
}

export function machineLabel(machine: string) {
  return machine.replace(/^M(\d+)$/i, "Machine $1");
}
