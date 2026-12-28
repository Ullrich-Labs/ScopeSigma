import { customerChangeDescription, formatCustomerDelta } from "@/domain/delta/customer-report";

export const roundedChangeTitle = "Rounded: the change is not zero but less than 1 hour";

export function CustomerReportChange({ value, display }: { value: string; display?: string }) {
  const description = customerChangeDescription(value);
  const text = display ?? formatCustomerDelta(value);
  return description ? <><span aria-hidden="true">{text}</span><span className="sr-only">{description}</span></> : text;
}
