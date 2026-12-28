/** Display-only helpers: stored counts, codes and ordering remain unchanged. */
export function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function uniqueLabels(labels: readonly string[]): string[] {
  return [...new Set(labels)];
}
