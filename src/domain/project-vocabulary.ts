/** Historical `tags.normalized_name` storage form (unchanged since M2A); keeps the unique constraint consistent with existing rows. */
export function storedTagName(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}

/** Comparison only: preserve the submitted display text and keys in storage. */
export function normalizeControlledName(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}
