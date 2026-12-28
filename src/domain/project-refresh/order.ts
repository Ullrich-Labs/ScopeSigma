import { equal } from "./units";

const retainedOrder = (side: string[], base: string[]) => { const refs = new Set(base); return side.filter(id => refs.has(id)); };
export function reordered(base: string[], side: string[]): boolean {
  const set = new Set(side);
  return !equal(base.filter(id => set.has(id)), retainedOrder(side, base));
}
export function orderConflict(base: string[], local: string[], file: string[]) {
  const fileRefs = new Set(file), baseRefs = new Set(base), common = new Set(local.filter(id => fileRefs.has(id)));
  const postBase = local.filter(id => !baseRefs.has(id) && common.has(id));
  const preceding = (rows: string[], id: string) => rows.slice(0, rows.indexOf(id)).filter(ref => common.has(ref));
  return (reordered(base, local) && reordered(base, file) && !equal(local.filter(id => common.has(id)), file.filter(id => common.has(id))))
    || postBase.some(id => !equal(preceding(local, id), preceding(file, id)));
}
export function mergeOrder(source: string[], other: string[], members: string[]): string[] {
  const wanted = new Set(members), result = source.filter(id => wanted.has(id)), placed = new Set(result);
  for (const [i, id] of other.entries()) {
    if (!wanted.has(id) || placed.has(id)) continue;
    let predecessor: string | undefined;
    for (let j = i - 1; j >= 0; j--) if (placed.has(other[j]!)) { predecessor = other[j]; break; }
    result.splice(predecessor === undefined ? 0 : result.indexOf(predecessor) + 1, 0, id); placed.add(id);
  }
  for (const id of members) if (!placed.has(id)) { result.push(id); placed.add(id); }
  return result;
}
/** Preserves ties and sparse keys; renumbers only on retained reordering or exhausted gaps. */
export function storedOrderKeys(local: string[], candidate: string[], keys: ReadonlyMap<string, number>): Map<string, number> {
  if (equal(local, candidate)) return new Map(candidate.map(id => [id, keys.get(id)!]));
  const candidateSet = new Set(candidate), retained = local.filter(id => candidateSet.has(id)), retainedSet = new Set(retained);
  const renumber = () => new Map(candidate.map((id, index) => [id, index]));
  if (!equal(retained, candidate.filter(id => retainedSet.has(id)))) return renumber();
  const result = new Map(retained.map(id => [id, keys.get(id)!]));
  for (const [i, id] of candidate.entries()) {
    if (retainedSet.has(id)) continue;
    const prev = i === 0 ? undefined : result.get(candidate[i - 1]!);
    let next: number | undefined;
    for (let j = i + 1; j < candidate.length; j++) if (result.has(candidate[j]!)) { next = result.get(candidate[j]!); break; }
    const key = prev === undefined ? next === undefined ? 0 : next - 1 : next === undefined ? prev + 1 : Math.floor((prev + next) / 2);
    if (key < 0 || key > 2147483647 || (prev !== undefined && key <= prev) || (next !== undefined && key >= next)) return renumber();
    result.set(id, key);
  }
  return result;
}
