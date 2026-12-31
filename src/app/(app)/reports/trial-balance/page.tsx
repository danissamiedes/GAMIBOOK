import { pageTitle } from "@/lib/brand";
import { prisma } from "@/lib/db";
import { sectionScope } from "@/lib/session-scope";
import { trialBalance } from "@/lib/ledger/reports";
import { formatAccountingDate, isoDate, parseAccountingDate, today } from "@/lib/dates";
import { totalLabel, typedSidesTree } from "@/lib/reports/tree";
import { Amount } from "@/components/report-amount";
import { accountDrill, drill } from "@/lib/reports/drill";
import {
  Alert,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
} from "@/components/ui";

export const metadata = { title: pageTitle("Trial Balance") };

/**
 * Trial Balance (SPEC §12.3). Built early because it is the first debugging
 * tool, and the first place a figure gets questioned — so every figure on it
 * leads to the lines behind it, over the period in the controls above.
 */
export default async function TrialBalancePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; asOf?: string; zero?: string }>;
}) {
  const scope = await sectionScope("REPORTS");
  const params = await searchParams;

  const company = await prisma.company.findFirstOrThrow({ where: { id: scope.companyId } });
  const asOf = parseAccountingDate(params.asOf ?? "") ?? today();
  const from = parseAccountingDate(params.from ?? "");
  const includeZeroRows = params.zero === "1";

  const report = await trialBalance({
    companyId: scope.companyId,
    asOf,
    from,
    includeZeroRows,
  });

  /** The period every figure on this page was struck for. */
  const range = { from, to: asOf };
  /** A sub-account roll-up is the parent and its children together. */
  const children = (parentId: string) =>
    report.rows.filter((row) => row.parentId === parentId).map((row) => row.accountId);

  /** The whole report: every account with a figure on it. */
  const everything = drill(
    report.rows.map((row) => row.accountId),
    range,
    "Trial balance",
  );

  const excelHref = `/reports/trial-balance/xlsx?asOf=${isoDate(asOf)}${
    from ? `&from=${isoDate(from)}` : ""
  }${includeZeroRows ? "&zero=1" : ""}`;

  return (
    <>
      <PageHeader
        title="Trial Balance"
        description={`${company.name} · ${
          from ? `${formatAccountingDate(from)} to ` : "up to "
        }${formatAccountingDate(asOf)} · ${company.baseCurrency}`}
      />

      <Card className="mb-4 print:hidden">
        <form className="flex flex-wrap items-end gap-3">
          <Field label="From (optional)">
            <Input type="date" name="from" defaultValue={params.from ?? ""} />
          </Field>
          <Field label="As of">
            <Input type="date" name="asOf" defaultValue={isoDate(asOf)} />
          </Field>
          <label className="flex h-9 items-center gap-2 text-sm">
            <input type="checkbox" name="zero" value="1" defaultChecked={includeZeroRows} />
            Show zero-balance accounts
          </label>
          <Button type="submit">Update</Button>
          <a href={excelHref}>
            <Button variant="secondary" type="button">
              Export to Excel
            </Button>
          </a>
          <a href={excelHref.replace("/xlsx?", "/pdf?")} target="_blank" rel="noreferrer">
            <Button variant="secondary" type="button">
              Export PDF
            </Button>
          </a>
        </form>
      </Card>

      {!report.balanced ? (
        <Alert tone="error">
          This trial balance does not balance — debits {report.totalDebit.toFixed(2)} against
          credits {report.totalCredit.toFixed(2)}. Something has written to the ledger outside the
          posting service. Do not rely on any report until this is resolved.
        </Alert>
      ) : null}

      {report.rows.length === 0 ? (
        <EmptyState title="Nothing posted in this period" />
      ) : (
        <Card>
          <DataTable>
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
                <th className="py-2">Code</th>
                <th className="py-2">Account</th>
                <th className="py-2 text-right">Debit</th>
                <th className="py-2 text-right">Credit</th>
              </tr>
            </thead>
            <tbody>
              {typedSidesTree(report.rows).map(({ row, depth, total }) =>
                total ? (
                  /* The parent's own line and its sub-accounts are above; this
                     nets them together. The report total below still counts
                     the individual accounts once, not this line. */
                  <tr
                    key={`${row.accountId}-total`}
                    className="border-b border-slate-100 font-medium dark:border-slate-800/60"
                  >
                    <td className="py-1.5" />
                    <td className="py-1.5">{totalLabel(row)}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {total.debit.isZero() ? (
                        ""
                      ) : (
                        <Amount
                          value={total.debit}
                          currency={company.baseCurrency}
                          href={drill(
                            [row.accountId, ...children(row.accountId)],
                            range,
                            totalLabel(row),
                          )}
                        />
                      )}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {total.credit.isZero() ? (
                        ""
                      ) : (
                        <Amount
                          value={total.credit}
                          currency={company.baseCurrency}
                          href={drill(
                            [row.accountId, ...children(row.accountId)],
                            range,
                            totalLabel(row),
                          )}
                        />
                      )}
                    </td>
                  </tr>
                ) : (
                  <tr
                    key={row.accountId}
                    className="border-b border-slate-100 dark:border-slate-800/60"
                  >
                    <td className="py-1.5 font-mono text-xs text-slate-500">{row.code}</td>
                    <td className={`py-1.5 ${depth === 1 ? "pl-6" : ""}`}>
                      <a
                        className="underline decoration-dotted underline-offset-2"
                        // ISO, not the display format: the account page parses
                        // yyyy-mm-dd only, so mm/dd/yyyy here opened the
                        // drill-down on a different period than the row.
                        href={`/reports/account/${row.accountId}?${
                          from ? `from=${isoDate(from)}&` : ""
                        }to=${isoDate(asOf)}`}
                      >
                        {row.name}
                      </a>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {row.debit.isZero() ? (
                        ""
                      ) : (
                        <Amount
                          value={row.debit}
                          currency={company.baseCurrency}
                          href={accountDrill(row.accountId, range)}
                        />
                      )}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">
                      {row.credit.isZero() ? (
                        ""
                      ) : (
                        <Amount
                          value={row.credit}
                          currency={company.baseCurrency}
                          href={accountDrill(row.accountId, range)}
                        />
                      )}
                    </td>
                  </tr>
                ),
              )}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-slate-300 font-semibold dark:border-slate-700">
                <td className="py-2" colSpan={2}>
                  Total
                </td>
                {/* Every account on the report, which is every line posted in
                    the period — the two columns are totalled there rather than
                    netted, because a trial balance spans both sides. */}
                <td className="py-2 text-right tabular-nums">
                  <Amount
                    value={report.totalDebit}
                    currency={company.baseCurrency}
                    href={everything}
                  />
                </td>
                <td className="py-2 text-right tabular-nums">
                  <Amount
                    value={report.totalCredit}
                    currency={company.baseCurrency}
                    href={everything}
                  />
                </td>
              </tr>
            </tfoot>
          </DataTable>
        </Card>
      )}
    </>
  );
}
