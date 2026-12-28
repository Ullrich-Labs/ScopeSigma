const returnToLimit = 1500;

export function safeReturnTo(value: string | undefined | null): string {
  if (!value || value.length > returnToLimit || !value.startsWith("/") || value.startsWith("//")
    || /[\\\s\p{Cc}]/u.test(value)) return "/";
  const url = new URL(value, "https://relative.invalid");
  if (url.origin !== "https://relative.invalid" || url.pathname.startsWith("//")
    || /^\/(?:sign-in|signed-out|api\/auth)(?:\/|$)/.test(url.pathname)) return "/";
  const normalized = url.pathname + url.search + url.hash;
  return normalized.length <= returnToLimit ? normalized : "/";
}
