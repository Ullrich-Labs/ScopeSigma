import { PROJECT_TRANSFER_LIMITS } from "@/contracts/project-transfer";
export type JsonBudget = Pick<{ [K in keyof typeof PROJECT_TRANSFER_LIMITS]: number }, "maxValueNodes" | "maxArrayLength" | "maxJsonDepth" | "maxTagReferences">;

/** Indexed traversal retains container keys and ancestor frames, with no per-scalar records. */
export function transferJsonBudgetExceeded(input: unknown, limits: JsonBudget = PROJECT_TRANSFER_LIMITS): boolean {
  type Frame = { value: unknown[] | Record<string, unknown>; keys?: string[]; index: number; depth: number };
  const stack: Frame[] = [];
  let nodes = 0;
  function admit(value: unknown, depth: number, tagArray = false): boolean {
    if (++nodes > limits.maxValueNodes || depth > limits.maxJsonDepth) return false;
    if (Array.isArray(value)) {
      if (value.length > limits.maxArrayLength || (tagArray && value.length > limits.maxTagReferences)) return false;
      stack.push({ value, index: 0, depth });
    } else if (value && typeof value === "object") {
      stack.push({ value: value as Record<string, unknown>, keys: Object.keys(value), index: 0, depth });
    }
    return true;
  }
  if (!admit(input, 1)) return true;
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.index === (frame.keys?.length ?? (frame.value as unknown[]).length)) { stack.pop(); continue; }
    const key = frame.keys ? frame.keys[frame.index++]! : frame.index++;
    if (!admit((frame.value as Record<PropertyKey, unknown>)[key], frame.depth + 1, key === "tags")) return true;
  }
  return false;
}
