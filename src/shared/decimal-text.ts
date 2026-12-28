const plainDecimal = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Display text of a plain decimal with only its significant digits (#925): "355.500000" → "355.5", "12.000000" → "12",
 * "0.000100" → "0.0001", "-4.250000" → "-4.25". Exact: it never rounds and never converts through a float. Text that is
 * not a plain decimal (blank, a draft such as "12.", a size code, whitespace) is returned unchanged, so invalid input is
 * never coerced into a different valid value. Stored precision is unaffected; this is presentation only.
 */
export function significantDecimal(value: string): string {
  const match = plainDecimal.exec(value);
  if (!match) return value;
  const [, sign, whole, fraction = ""] = match;
  const integer = whole!.replace(/^0+(?=\d)/, "");
  const digits = fraction.replace(/0+$/, "");
  const text = digits ? `${integer}.${digits}` : integer;
  return sign && /[1-9]/.test(text) ? `-${text}` : text;
}

/** `significantDecimal` for a value that may be absent or non-text; other values are returned as they are. */
export function significantDecimalValue<T>(value: T): T | string {
  return typeof value === "string" ? significantDecimal(value) : value;
}
