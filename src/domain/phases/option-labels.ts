type PhaseOption = {
  id: string;
  revisionId: string;
  isCurrent: boolean;
  values: { name: string; phaseCode: string | null; startDate: string | null; finishDate: string | null };
};

const byId = (a: PhaseOption, b: PhaseOption) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Names need not be unique. Disambiguate current choices without revision numbers. */
export function phaseOptionLabels(phases: readonly PhaseOption[], nameKey = (name: string) => name.trim().toLowerCase()): Map<string, string> {
  const groups = new Map<string, PhaseOption[]>();
  for (const phase of phases) if (phase.isCurrent) {
    const key = nameKey(phase.values.name);
    const group = groups.get(key) ?? [];
    group.push(phase);
    groups.set(key, group);
  }
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    const codes = group.map(phase => phase.values.phaseCode?.trim() || null);
    const dates = group.map(({ values }) => values.startDate || values.finishDate
      ? `${values.startDate ?? "Undated"} → ${values.finishDate ?? "Undated"}` : null);
    const unique = (values: (string | null)[]) => values.every(Boolean) && new Set(values).size === values.length;
    const ordinals = new Map([...group].sort((a, b) => byId(a, b)).map((phase, index) => [phase.id, index + 1]));
    const suffixes = unique(codes) ? codes : unique(dates) ? dates : group.map(phase =>
      `phase ${ordinals.get(phase.id)}`);
    group.forEach((phase, index) => labels.set(phase.revisionId,
      group.length === 1 ? phase.values.name : `${phase.values.name} · ${suffixes[index]}`));
  }
  // A literal singleton name can itself look like one of the generated labels.
  const counts = new Map<string, number>();
  for (const label of labels.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  const used = new Set(labels.values());
  for (const phase of phases.filter(phase => phase.isCurrent).sort((a, b) => byId(a, b))) {
    const label = labels.get(phase.revisionId)!;
    if (counts.get(label)! > 1 && groups.get(nameKey(phase.values.name))!.length > 1) {
      let ordinal = 1;
      while (used.has(`${label} · phase ${ordinal}`)) ordinal++;
      const distinct = `${label} · phase ${ordinal}`;
      labels.set(phase.revisionId, distinct);
      used.add(distinct);
    }
  }
  // A current phase may literally be named like a historical option; keep options distinct.
  for (const phase of phases) if (!phase.isCurrent) {
    const base = `${phase.values.name} · pinned historical revision`;
    let label = base;
    for (let ordinal = 1; used.has(label); ordinal++) label = `${base} · ${ordinal}`;
    labels.set(phase.revisionId, label);
    used.add(label);
  }
  return labels;
}
