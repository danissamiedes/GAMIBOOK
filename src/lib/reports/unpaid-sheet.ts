import type { UnpaidReport } from "@/lib/reports/unpaid";
import { cellNumber, type ReportSheet, type SheetRow } from "@/lib/reports/xlsx";

/**
 * The workbook shape shared by the unpaid bills and open invoices reports —
 * the same grouping, counts and subtotals the screen shows, so the file can
 * be read straight off without rebuilding anything.
 */
export function openDocumentSheet(options: {
  name: string;
  company: string;
  reportName: string;
  partyLabel: string;
  asOf: string;
  baseCurrency: string;
  report: UnpaidReport;
}): ReportSheet {
  const rows: SheetRow[] = [];

  for (const group of options.report.groups) {
    rows.push({
      cells: [`${group.partyName} (${group.documents.length})`],
      style: "group",
    });
    for (const document of group.documents) {
      rows.push({
        cells: [
          document.date,
          document.type,
          document.number ?? null,
          document.label,
          document.dueDate,
          // Blank rather than negative on something not yet due.
          document.pastDue > 0 ? document.pastDue : null,
          document.currency,
          cellNumber(document.amount),
          cellNumber(document.openBalance),
        ],
        indent: 1,
      });
    }
    rows.push({
      cells: [
        `Total for ${group.partyName}`,
        null,
        null,
        null,
        null,
        null,
        options.baseCurrency,
        cellNumber(group.amount),
        cellNumber(group.openBalance),
      ],
      style: "subtotal",
    });
  }

  rows.push({
    cells: [
      "Total",
      null,
      null,
      null,
      null,
      null,
      options.baseCurrency,
      cellNumber(options.report.amount),
      cellNumber(options.report.openBalance),
    ],
    style: "total",
  });

  if (!options.report.singleCurrency) {
    rows.push({
      cells: [
        `Each line is in its own currency; the totals are in ${options.baseCurrency} at each document's rate.`,
      ],
      style: "note",
    });
  }

  return {
    name: options.name,
    title: options.company,
    subtitles: [
      options.reportName,
      `As at ${options.asOf}`,
      `Totals in ${options.baseCurrency}`,
    ],
    columns: [
      { label: "Date", kind: "date" },
      { label: "Transaction type", kind: "text", width: 18 },
      { label: "Number", kind: "text", width: 16 },
      { label: "Description", kind: "text", width: 30 },
      { label: "Due date", kind: "date" },
      { label: "Past due", kind: "number", width: 10 },
      { label: "Currency", kind: "text", width: 10 },
      { label: "Amount", kind: "money" },
      { label: "Open balance", kind: "money" },
    ],
    landscape: true,
    rows,
  };
}
