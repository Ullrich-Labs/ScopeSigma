import { plainMessage } from "@/shared/plain-language";

export function CalculationWarning({ warning }: { warning: { code: string; message: string } }) {
  return <div><span>{plainMessage(warning.message)}</span><details><summary>Technical details</summary><pre className="record-json">{JSON.stringify(warning, null, 2)}</pre></details></div>;
}
