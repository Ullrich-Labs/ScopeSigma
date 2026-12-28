import { z } from "zod";
export const boundedInputRecord = z.record(z.string().max(200), z.unknown()).superRefine((value, context) => {
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }]; let count = 0;
  while (pending.length) {
    const entry = pending.pop()!;
    if (++count > 20_000 || entry.depth > 32 || typeof entry.value === "string" && entry.value.length > 16_000 ||
      entry.value && typeof entry.value === "object" && Object.keys(entry.value).length > 1000) {
      context.addIssue({ code: "custom", message: "Calculator inputs exceed size, count or nesting limits." }); return;
    }
    if (entry.value && typeof entry.value === "object") for (const child of Object.values(entry.value)) pending.push({ value: child, depth: entry.depth + 1 });
  }
});
