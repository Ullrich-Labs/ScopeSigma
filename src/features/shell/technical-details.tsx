import type { ReactNode } from "react";

export function technicalDetails(children: ReactNode) {
  return <details><summary>Technical details</summary>{children}</details>;
}
