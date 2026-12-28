/** A textarea reports LF; an edit followed by undo must retain stored CR/CRLF. */
export function preserveStoredTitle(value: string, original?: string): string {
  return original !== undefined && value === original.replace(/\r\n?/g, "\n") ? original : value;
}
