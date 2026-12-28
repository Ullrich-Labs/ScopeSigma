export const validActionFilter = (value: string) => value.length <= 100 && (!value || /^[a-z][a-z0-9_.]*$/.test(value));
export function localTime(iso: string, kind: "card" | "row" | "clock" = "card") {
    const date = new Date(iso);
    const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", ...(kind === "row" ? { second: "2-digit" } : {}) }).format(date);
    if (kind === "clock")
        return clock;
    const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }).format(date);
    return `${day}${kind === "card" ? "," : ""} ${clock}`;
}
export const utcTime = (iso: string) => new Date(iso).toISOString().replace("T", " ").replace("Z", " UTC");
export function verboseTimeLeft(until: string | undefined, now: number) {
    const remaining = until ? Date.parse(until) - now : 0;
    if (!(remaining > 0))
        return null;
    return remaining < 60000 ? "less than 1 min left" : `${Math.ceil(remaining / 60000)} min left`;
}

export function restartWithin24h(status: { lastDatabaseRestart?: { at: string } | null } | undefined, now: number): string | null {
    const at = status?.lastDatabaseRestart?.at;
    const age = at ? now - Date.parse(at) : NaN;
    return at && age >= -300_000 && age < 86_400_000 ? at : null;
}
export const fullDateTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeStyle: "short" }).format(new Date(iso));
