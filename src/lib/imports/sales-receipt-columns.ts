/**
 * The sales receipt sheet (SPEC §8.3):
 *
 *   DATE | NUM | CUSTOMER | DESCRIPTION | AMOUNT | ACCOUNT | DEPOSITED TO |
 *   LINK TO FILE
 *
 * A sales receipt is a sale that was paid on the spot: no invoice was raised
 * first, nothing ever sat in receivables, and the money arrived the same day.
 * The sheet is the expense sheet turned around — income rather than cost,
 * a customer rather than a payee.
 *
 * Three things to know about the columns.
 *
 * **CUSTOMER is required.** The receipt is recorded as an invoice settled the
 * same day (see `sales-receipts.ts` for why), and an invoice has to say whose
 * it is. A blank cell stops its row rather than inventing a walk-in.
 *
 * **ACCOUNT is the income account.** What was sold, in the sheet's own words —
 * Sales, Service Income, Rental — mapped once to a real income account and
 * then remembered, exactly as the expense sheet's categories are.
 *
 * **DEPOSITED TO is optional.** A month of receipts is often all cash, and
 * then one answer on the review screen covers the file. A month where some
 * takings were banked and some stayed in the drawer needs to say so row by
 * row, and this is the column that does it. A blank cell falls back to the
 * answer given on the review screen, so a sheet without the column behaves
 * exactly as it always did.
 *
 * **There is no DUE DATE.** It is paid, so there is nothing to fall due.
 *
 * Definitions live here alone so the template generator and the parser cannot
 * drift apart, exactly as they do for the other imports.
 */

export type SalesReceiptColumnKey =
  | "date"
  | "num"
  | "customer"
  | "description"
  | "amount"
  | "account"
  | "depositAccount"
  | "fileLink";

export type SalesReceiptColumnDefinition = {
  key: SalesReceiptColumnKey;
  /** What the header says in the sheet. */
  header: string;
  required: boolean;
  /** Other spellings seen in the wild, matched case- and space-insensitively. */
  aliases: string[];
  note: string;
};

export const SALES_RECEIPT_IMPORT_COLUMNS: SalesReceiptColumnDefinition[] = [
  {
    key: "date",
    header: "DATE",
    required: true,
    aliases: ["receipt date", "sale date", "transaction date", "date paid", "date sold"],
    note: "The day of the sale. The income and the money both post on it.",
  },
  {
    key: "num",
    header: "NUM",
    required: true,
    aliases: ["no", "number", "ref", "reference", "receipt no", "or no", "official receipt"],
    note: "Your own receipt number. Required, and kept on both the sale and the payment, leading zeros and all.",
  },
  {
    key: "customer",
    header: "CUSTOMER",
    required: true,
    aliases: ["name", "client", "customer name", "sold to", "payer", "paid by", "buyer"],
    note: "Who paid. Matched to a customer already on file; an unfamiliar name is created as the import runs.",
  },
  {
    key: "description",
    header: "DESCRIPTION",
    required: true,
    aliases: ["particulars", "details", "memo", "item", "sold"],
    note: "What was sold. It becomes the sale's only line.",
  },
  {
    key: "amount",
    header: "AMOUNT",
    required: true,
    aliases: ["total", "amount paid", "amount received", "sales", "price"],
    note: "What was received, in full. Commas and currency symbols are fine; a blank or zero row is skipped.",
  },
  {
    key: "account",
    header: "ACCOUNT",
    required: true,
    aliases: ["category", "income account", "account name", "revenue account", "classification"],
    note: "The sheet's own category — Sales, Service Income. Mapped to a real income account once, then remembered.",
  },
  {
    key: "depositAccount",
    header: "DEPOSITED TO",
    // Optional on purpose: see the note above. Blank means "whatever the
    // review screen said", which is the right answer for an all-cash sheet.
    required: false,
    aliases: [
      "deposited in",
      "deposited into",
      "deposit account",
      "bank",
      "bank account",
      "received in",
      "paid into",
      "cash account",
      "money went to",
    ],
    note: "Where the money went — Cash on Hand, your bank. Leave it blank, or leave the column out, and the one account you pick on the review screen covers every row.",
  },
  {
    key: "fileLink",
    header: "LINK TO FILE",
    required: false,
    aliases: ["file", "receipt", "attachment", "link", "file name"],
    note: "The receipt's file name or link, kept with the payment so the paperwork can be found.",
  },
];

/** Headers compare ignoring case, spaces, dots, dashes and underscores. */
export function normaliseHeader(value: string): string {
  return value.trim().toLowerCase().replace(/[\s._-]+/g, " ");
}

export function salesReceiptColumnFor(header: string): SalesReceiptColumnDefinition | undefined {
  const wanted = normaliseHeader(header);
  return SALES_RECEIPT_IMPORT_COLUMNS.find(
    (column) =>
      normaliseHeader(column.header) === wanted ||
      column.aliases.some((alias) => normaliseHeader(alias) === wanted),
  );
}
