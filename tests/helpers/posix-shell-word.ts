/** Quote a fixture value as one literal POSIX shell word. */
export function posixShellWord(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}
