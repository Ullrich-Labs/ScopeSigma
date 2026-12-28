"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const browser = () => true;
const server = () => false;
const options = { dateStyle: "medium", timeStyle: "medium" } as const;
const local = new Intl.DateTimeFormat("en-GB", options);
const utc = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });

export function LocalTimestamp({ iso }: { iso: string }) {
  const hydrated = useSyncExternalStore(subscribe, browser, server);
  return <time dateTime={iso} title={iso}>{(hydrated ? local : utc).format(new Date(iso))}</time>;
}
