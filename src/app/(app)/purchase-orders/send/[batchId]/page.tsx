import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { sectionScope } from "@/lib/session-scope";
import {
  batchWithItems,
  discardRemaining,
  processBatch,
  retryFailed,
  sendingPlan,
} from "@/lib/email/bulk-send";
import { dryRun } from "@/lib/email/gmail";
import { PostingError } from "@/lib/errors";
import { formatMoney } from "@/lib/currency";
import { Alert, Button, Card, DataTable, PageHeader } from "@/components/ui";
import { KeepSending } from "@/components/keep-sending";

/**
 * The result of a bulk send of purchase orders (SPEC §10.1, §8.1a): every
 * message with its outcome, the vendors who were excluded and why, and a
 * retry that touches only what failed.
 *
 * The same screen as the work orders one, reading the same batch tables —
 * what differs is the section it is scoped to and the word for the party.
 */
export default async function PurchaseOrderBulkSendResultPage({
  params,
  searchParams,
}: {
  params: Promise<{ batchId: string }>;
  searchParams: Promise<{ error?: string; paused?: string; was?: string }>;
}) {
  const scope = await sectionScope("VENDORS");
  const { batchId } = await params;
  const { error, paused, was } = await searchParams;

  const detail = await batchWithItems(scope.companyId, batchId);
  if (!detail) notFound();

  const { batch, items } = detail;
  const remaining = items.filter((item) => item.status === "QUEUED").length;
  const { stalled, autoSend } = sendingPlan({ remaining, paused, was });

  async function retry() {
    "use server";
    const inner = await sectionScope("VENDORS");
    try {
      await retryFailed({ companyId: inner.companyId, batchId, userId: inner.userId });
    } catch (thrown) {
      if (thrown instanceof PostingError) {
        redirect(`/purchase-orders/send/${batchId}?error=${encodeURIComponent(thrown.message)}`);
      }
      throw thrown;
    }
    redirect(`/purchase-orders/send/${batchId}`);
  }

  async function resume() {
    "use server";
    const inner = await sectionScope("VENDORS");
    const before = remaining;
    await processBatch(inner.companyId, batchId);
    // What the queue looked like going in, so the page that comes back can
    // tell a pass that did nothing from one that is simply not finished.
    redirect(`/purchase-orders/send/${batchId}?was=${before}`);
  }

  async function discard() {
    "use server";
    const inner = await sectionScope("VENDORS");
    try {
      await discardRemaining({ companyId: inner.companyId, batchId, userId: inner.userId });
    } catch (thrown) {
      if (thrown instanceof PostingError) {
        redirect(`/purchase-orders/send/${batchId}?error=${encodeURIComponent(thrown.message)}`);
      }
      throw thrown;
    }
    redirect(`/purchase-orders/send/${batchId}`);
  }

  const statusTone =
    batch.status === "COMPLETED" ? "success" : batch.status === "COMPLETED_WITH_FAILURES" ? "warning" : "info";

  return (
    <>
      <PageHeader
        title="Bulk send"
        description={`${batch.sentCount} of ${batch.totalCount} sent · ${
          batch.groupByConsultant ? "one email per vendor" : "one email per purchase order"
        } · started ${batch.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC`}
      />

      {error ? <Alert tone="error">{decodeURIComponent(error)}</Alert> : null}

      <Alert tone={statusTone}>
        {batch.status === "COMPLETED" ? (
          <>All {batch.sentCount} emails went out{dryRun() ? " (dry run — nothing actually sent)" : ""}.</>
        ) : batch.status === "COMPLETED_WITH_FAILURES" ? (
          <>
            {batch.sentCount} sent, <strong>{batch.failedCount} failed</strong>. Retrying re-sends
            only the failures.
          </>
        ) : remaining > 0 ? (
          <>
            {batch.sentCount} of {batch.totalCount} sent, <strong>{remaining} still to go</strong>.
            A send stops itself before the server would cut it off, so the rest are queued and
            carry on by themselves while this page is open — stop them below if you need to.
            Nothing already sent goes out twice.
          </>
        ) : (
          <>This batch is still working through its queue.</>
        )}
        {batch.skippedCount > 0 ? (
          <> {batch.skippedCount} vendor(s) were excluded — listed below with the reason.</>
        ) : null}
      </Alert>

      <div className="mt-4 flex flex-wrap gap-2">
        {batch.failedCount > 0 ? (
          <form action={retry}>
            <Button type="submit">Retry failed only</Button>
          </form>
        ) : null}
        {/* Asks for the next pass as soon as the last one lands, so eighteen
            documents are not eighteen presses. */}
        {remaining > 0 ? (
          <KeepSending
            auto={autoSend}
            remaining={remaining}
            resume={resume}
            stopHref={`/purchase-orders/send/${batch.id}?paused=1`}
            stalled={stalled}
            noun="purchase order"
          />
        ) : null}
        {remaining > 0 ? (
          <form action={discard}>
            {/* The other honest answer. If these went out another way, the
                queue is stale rather than unfinished, and sending it would put
                a second copy in someone's inbox. */}
            <Button variant="secondary" type="submit">
              Discard the rest without sending
            </Button>
          </form>
        ) : null}
        <Link href="/purchase-orders/send">
          <Button variant="secondary">Back to selection</Button>
        </Link>
        <Link href={`/email-log?batch=${batch.id}`}>
          <Button variant="ghost">See the email log for this batch</Button>
        </Link>
      </div>

      <Card className="mt-6">
        <DataTable>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500 dark:border-slate-800">
              <th className="py-2">Vendor</th>
              <th className="py-2">To</th>
              <th className="py-2">Documents</th>
              <th className="py-2 text-right">Total</th>
              <th className="py-2">Result</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-b border-slate-100 dark:border-slate-800/60">
                <td className="py-2">{item.consultantName}</td>
                <td className="py-2 text-xs">
                  {item.toAddresses.join(", ") || <span className="text-slate-400">—</span>}
                  {item.ccAddresses.length > 0 ? (
                    <div className="text-slate-500">cc {item.ccAddresses.join(", ")}</div>
                  ) : null}
                </td>
                <td className="py-2 text-xs">
                  {item.documents.map((document, index) => (
                    <span key={document!.id}>
                      {index > 0 ? ", " : ""}
                      <Link className="underline" href={`/purchase-orders/${document!.id}`}>
                        {document!.workOrderNumber ?? "draft"}
                      </Link>
                    </span>
                  ))}
                </td>
                <td className="py-2 text-right tabular-nums">
                  {item.documents.length > 0
                    ? formatMoney(
                        item.documents
                          .reduce((total, document) => total + Number(document!.total), 0)
                          .toFixed(2),
                        item.documents[0]!.currency,
                      )
                    : "—"}
                </td>
                <td className="py-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] uppercase tracking-wide ${
                      item.status === "SENT"
                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                        : item.status === "FAILED"
                          ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200"
                          : item.status === "SKIPPED"
                            ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                            : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    }`}
                  >
                    {item.status.toLowerCase()}
                  </span>
                  {item.reason ? (
                    <div className="mt-1 max-w-sm text-xs text-slate-600 dark:text-slate-400">
                      {item.reason}
                    </div>
                  ) : null}
                  {item.attempts > 1 ? (
                    <div className="text-xs text-slate-400">{item.attempts} attempts</div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      </Card>
    </>
  );
}
