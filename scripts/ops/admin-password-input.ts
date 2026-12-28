/** Bound raw bytes first and decode once, preserving UTF-8 across stream chunks. */
export async function readPasswordLine(input: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.byteLength;
    if (size > 4096) throw new Error("Password input is too large.");
    chunks.push(chunk);
  }
  const password = Buffer.concat(chunks).toString("utf8").replace(/\r\n$|[\r\n]$/, "");
  if (/[\r\n]/.test(password)) throw new Error("Provide one password line on stdin.");
  return password;
}
