import { describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { cellNumber, reportWorkbook, type ReportSheet } from "@/lib/reports/xlsx";

/**
 * The workbook a report exports (SPEC §12).
 *
 * What a CSV could not do is what is worth testing: figures that arrive as
 * numbers, a heading block, indentation that survives the trip, and totals
 * that are visibly totals.
 */
const sheet: ReportSheet = {
  name: "Balance Sheet",
  title: "Pickle Farm",
  subtitles: ["Balance Sheet", "As at 12/31/2026", "Amounts in PHP"],
  columns: [
    { label: "Code", kind: "text", width: 10 },
    { label: "Account", kind: "text", width: 40 },
    { label: "Amount", kind: "money" },
  ],
  indentColumn: 2,
  rows: [
    { cells: [null, "Current assets"], style: "group" },
    { cells: ["1000", "Cash on hand", 1500.5], indent: 1 },
    { cells: ["1010", "Petty cash", -20], indent: 2 },
    { cells: [null, "Total current assets", 1480.5], style: "subtotal", indent: 1 },
    { cells: [null, "Total assets", 1480.5], style: "total" },
  ],
};

async function read(bytes: Buffer) {
  const book = new ExcelJS.Workbook();
  // ExcelJS types `load` as taking a resizable Buffer; what we have is a
  // plain one, and the library reads either.
  await book.xlsx.load(bytes as unknown as Parameters<typeof book.xlsx.load>[0]);
  return book.worksheets[0];
}

describe("a report as a workbook", () => {
  it("opens with the company and the report's own heading block", async () => {
    const worksheet = await read(await reportWorkbook(sheet));
    expect(worksheet.name).toBe("Balance Sheet");
    expect(worksheet.getCell("A1").value).toBe("Pickle Farm");
    expect(worksheet.getCell("A1").font?.bold).toBe(true);
    expect(worksheet.getCell("A2").value).toBe("Balance Sheet");
    expect(worksheet.getCell("A4").value).toBe("Amounts in PHP");
    // Row 5 is blank, so the column headings are row 6 and the figures start
    // below them — and the headings stay put when the sheet is scrolled.
    expect(worksheet.getCell("A6").value).toBe("Code");
    expect(worksheet.views[0]).toMatchObject({ state: "frozen", ySplit: 6 });
  });

  it("writes money as numbers Excel can add up, not as text", async () => {
    const worksheet = await read(await reportWorkbook(sheet));
    const cash = worksheet.getCell("C8");
    expect(cash.value).toBe(1500.5);
    expect(typeof cash.value).toBe("number");
    expect(cash.numFmt).toBe("#,##0.00;(#,##0.00)");
    // A negative shows in brackets, the way a ledger prints one.
    expect(worksheet.getCell("C9").value).toBe(-20);
  });

  it("keeps a sub-account indented under its parent", async () => {
    const worksheet = await read(await reportWorkbook(sheet));
    expect(worksheet.getCell("B8").alignment?.indent).toBe(1);
    expect(worksheet.getCell("B9").alignment?.indent).toBe(2);
    // The indent belongs to the name column, not to the code beside it.
    expect(worksheet.getCell("A8").alignment?.indent ?? 0).toBe(0);
  });

  it("rules off the totals and bolds them, as the page does", async () => {
    const worksheet = await read(await reportWorkbook(sheet));
    const subtotal = worksheet.getRow(10);
    expect(subtotal.font?.bold).toBe(true);
    expect(subtotal.getCell(3).border?.top?.style).toBe("thin");
    const total = worksheet.getRow(11);
    expect(total.getCell(3).border?.bottom?.style).toBe("double");
    const heading = worksheet.getRow(7);
    expect(heading.font?.bold).toBe(true);
  });

  it("takes a decimal straight from the ledger", () => {
    expect(cellNumber({ toFixed: () => "1234.50" })).toBe(1234.5);
    expect(cellNumber(null)).toBeNull();
  });

  it("makes a tab name Excel will accept", async () => {
    const worksheet = await read(
      await reportWorkbook({ ...sheet, name: "P&L: 2026/27 [draft] — a very long name indeed" }),
    );
    expect(worksheet.name.length).toBeLessThanOrEqual(31);
    expect(worksheet.name).not.toMatch(/[\\/?*[\]:]/);
  });
});
