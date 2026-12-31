import { describe, expect, it } from "vitest";
import { accountGroups, matches, narrow, oneGroup } from "@/components/picker-options";

const CHART = accountGroups([
  {
    label: "Liabilities",
    accounts: [
      { id: "a", code: "2100", name: "Loan Payable" },
      { id: "b", code: "2200", name: "Accounts Payable" },
    ],
  },
  {
    label: "Assets",
    accounts: [{ id: "c", code: "1210", name: "Staff Loans" }],
  },
]);

describe("what a typed word finds", () => {
  it("matches anywhere in the row, not just at the start", () => {
    expect(matches("2100 — Loan Payable", "loan")).toBe(true);
    expect(matches("1210 — Staff Loans", "loan")).toBe(true);
  });

  it("finds an account by its number", () => {
    expect(matches("2100 — Loan Payable", "2100")).toBe(true);
  });

  it("ignores case, as somebody typing quickly does", () => {
    expect(matches("2100 — Loan Payable", "LOAN")).toBe(true);
  });

  it("wants every word, in any order", () => {
    expect(matches("2100 — Loan Payable", "loan pay")).toBe(true);
    expect(matches("2100 — Loan Payable", "pay loan")).toBe(true);
    expect(matches("2100 — Loan Payable", "loan rent")).toBe(false);
  });

  it("treats nothing typed as no question asked", () => {
    expect(matches("anything at all", "   ")).toBe(true);
  });
});

describe("narrowing a chart", () => {
  it("keeps the groups the matches are in, and drops the rest", () => {
    expect(narrow(CHART, "loan")).toEqual([
      { label: "Liabilities", options: [{ value: "a", label: "2100 — Loan Payable" }] },
      { label: "Assets", options: [{ value: "c", label: "1210 — Staff Loans" }] },
    ]);
  });

  it("drops a group once nothing in it answers", () => {
    expect(narrow(CHART, "staff").map((group) => group.label)).toEqual(["Assets"]);
  });

  it("hands back the whole chart when nothing is typed", () => {
    expect(narrow(CHART, "")).toBe(CHART);
  });

  it("can come back with nothing at all", () => {
    expect(narrow(CHART, "zzz")).toEqual([]);
  });
});

describe("the shapes a picker takes", () => {
  it("writes an account as its code and name, in its section", () => {
    expect(CHART[0]).toEqual({
      label: "Liabilities",
      options: [
        { value: "a", label: "2100 — Loan Payable" },
        { value: "b", label: "2200 — Accounts Payable" },
      ],
    });
  });

  it("leaves a plain list without a heading", () => {
    expect(oneGroup([{ value: "x", label: "Acme" }])).toEqual([
      { label: null, options: [{ value: "x", label: "Acme" }] },
    ]);
  });
});
