import Link from "next/link";
import { formatMoney } from "@/lib/currency";

/**
 * A figure on a report, drillable where there is something behind it.
 *
 * The same dotted underline the account names carry, because it means the
 * same thing: this leads to what it is made of. A figure with no link — a
 * computed one, or a nil — is printed exactly as it was before, so the
 * underline stays a promise rather than a decoration.
 */
export function Amount({
  value,
  currency,
  href,
}: {
  value: { toFixed: (digits: number) => string };
  currency: string;
  href?: string | null;
}) {
  const text = formatMoney(value.toFixed(2), currency);
  if (!href) return <>{text}</>;
  return (
    <Link className="underline decoration-dotted underline-offset-2" href={href}>
      {text}
    </Link>
  );
}
