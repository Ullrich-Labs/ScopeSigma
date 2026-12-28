/** Match only a single address for the tenant. Do not rewrite mailbox aliases. */
export function normalizeAccessAddress(input: string): string | undefined {
  const address = input.trim().toLowerCase().normalize("NFC");
  if (address.length <= 254 && /^[^@\s,;<>\p{Cc}\p{Cf}]+@[^@\s,;<>\p{Cc}\p{Cf}]+$/u.test(address)) return address;
}
