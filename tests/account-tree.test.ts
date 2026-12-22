import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkParent,
  parentOptions,
  treeOrder,
  withParentNames,
} from "@/lib/ledger/account-tree";
import { updateAccount } from "@/lib/ledger/edit-account";
import {
  amountTree,
  sidesTree,
  typedSidesTree,
  withParentsOfVisible,
} from "@/lib/reports/tree";
import { postJournalEntry } from "@/lib/ledger/post";
import { profitAndLoss } from "@/lib/reports/profit-loss";
import { trialBalance } from "@/lib/ledger/reports";
import { withCompanyScope } from "@/lib/company-scope";
import { money } from "@/lib/money";
import { makeCompanyWithChart, makeUser, prisma, resetDatabase } from "./helpers";

/**
 * Parent and sub-accounts (SPEC §4.1).
 *
 * The one thing these tests are really guarding is that a subtotal never
 * changes a total. Every report assertion below checks the section total as
 * well as the roll-up, because a grouping feature that quietly double-counts
 * is worse than no grouping at all.
 */

describe("parent and sub-accounts", () => {
  let fixture: Awaited<ReturnType<typeof makeCompanyWithChart>>;
  let scope: Awaited<ReturnType<typeof withCompanyScope>>;

  beforeEach(async () => {
    await resetDatabase();
    fixture = await makeCompanyWithChart("Tree Co", "PHP");
    const user = await makeUser("OWNER", fixture.company.id);
    scope = await withCompanyScope(user.id, fixture.company.id);
  });

  afterAll(async () => {
    await resetDatabase();
    await prisma.$disconnect();
  });

  const account = (code: string, name: string, parentId: string | null = null) =>
    prisma.account.create({
      data: {
        companyId: fixture.company.id,
        code,
        name,
        type: "EXPENSE",
        subtype: "EXPENSE",
        parentId,
      },
    });

  const post = (date: string, lines: Parameters<typeof postJournalEntry>[0]["lines"]) =>
    postJournalEntry({
      companyId: fixture.company.id,
      date: new Date(`${date}T00:00:00Z`),
      sourceType: "MANUAL",
      lines,
    });

  describe("the rules", () => {
    it("accepts a top-level account as a parent", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers");

      const check = await checkParent({
        companyId: fixture.company.id,
        accountId: child.id,
        parentId: parent.id,
      });
      expect(check).toMatchObject({ ok: true, parent: { code: "6900" } });
    });

    it("refuses two levels", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);
      const grandchild = await account("6911", "Hoops");

      expect(
        await checkParent({
          companyId: fixture.company.id,
          accountId: grandchild.id,
          parentId: child.id,
        }),
      ).toEqual({ ok: false, problem: "parentHasParent" });
    });

    it("refuses to make a parent into a child", async () => {
      const parent = await account("6900", "Payroll");
      await account("6910", "Teachers", parent.id);
      const other = await account("7900", "Admin");

      expect(
        await checkParent({
          companyId: fixture.company.id,
          accountId: parent.id,
          parentId: other.id,
        }),
      ).toEqual({ ok: false, problem: "parentOfParent" });
    });

    it("refuses self-parenting and an account from another company", async () => {
      const own = await account("6900", "Payroll");
      const other = await makeCompanyWithChart("Someone Else", "PHP");

      expect(
        await checkParent({
          companyId: fixture.company.id,
          accountId: own.id,
          parentId: own.id,
        }),
      ).toEqual({ ok: false, problem: "parentIsSelf" });

      expect(
        await checkParent({
          companyId: fixture.company.id,
          accountId: own.id,
          parentId: other.code("6200").id,
        }),
      ).toEqual({ ok: false, problem: "parentNotFound" });
    });

    it("offers nothing to an account that already has sub-accounts", async () => {
      const parent = await account("6900", "Payroll");
      await account("6910", "Teachers", parent.id);

      expect(
        await parentOptions({ companyId: fixture.company.id, accountId: parent.id }),
      ).toEqual([]);
    });

    it("keeps the current parent on the list even once it is deactivated", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);
      await prisma.account.update({ where: { id: parent.id }, data: { isActive: false } });

      const offered = await parentOptions({
        companyId: fixture.company.id,
        accountId: child.id,
        currentParentId: parent.id,
      });
      expect(offered.map((row) => row.id)).toContain(parent.id);

      // Still not offered to anyone else, because it is archived.
      const stranger = await account("7900", "Admin");
      const others = await parentOptions({
        companyId: fixture.company.id,
        accountId: stranger.id,
      });
      expect(others.map((row) => row.id)).not.toContain(parent.id);
    });
  });

  describe("choosing a parent files the account with it", () => {
    it("takes the parent's type and subtype, whatever the form said", async () => {
      const parent = await prisma.account.create({
        data: {
          companyId: fixture.company.id,
          code: "5900",
          name: "Cost of sales",
          type: "EXPENSE",
          subtype: "COST_OF_SALES",
        },
      });
      const child = await account("5910", "Materials");

      const result = await updateAccount(scope, child.id, {
        code: "5910",
        name: "Materials",
        // The form still carries the old section; the parent overrules it.
        type: "EXPENSE",
        subtype: "EXPENSE",
        parentId: parent.id,
      });
      expect(result.ok).toBe(true);

      const stored = await prisma.account.findUniqueOrThrow({ where: { id: child.id } });
      expect(stored.subtype).toBe("COST_OF_SALES");
      expect(stored.parentId).toBe(parent.id);
    });

    it("moves the sub-accounts when the parent moves section", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);

      const result = await updateAccount(scope, parent.id, {
        code: "6900",
        name: "Payroll",
        type: "EXPENSE",
        subtype: "COST_OF_SALES",
      });
      expect(result.ok).toBe(true);

      const stored = await prisma.account.findUniqueOrThrow({ where: { id: child.id } });
      expect(stored.subtype).toBe("COST_OF_SALES");
    });

    it("refuses a type change when a sub-account has postings", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);
      await post("2026-03-01", [
        { accountId: child.id, debit: "100.00" },
        { accountId: fixture.code("1000").id, credit: "100.00" },
      ]);

      expect(
        await updateAccount(scope, parent.id, {
          code: "6900",
          name: "Payroll",
          type: "ASSET",
          subtype: "OTHER_CURRENT_ASSET",
        }),
      ).toEqual({ ok: false, problem: "typeLockedChildren" });
    });
  });

  describe("ordering", () => {
    it("puts each child under its parent, by code", () => {
      const rows = [
        { accountId: "a", code: "6900", parentId: null },
        { accountId: "b", code: "7900", parentId: null },
        { accountId: "c", code: "6920", parentId: "a" },
        { accountId: "d", code: "6910", parentId: "a" },
      ];
      expect(treeOrder(rows).map((node) => [node.row.code, node.depth])).toEqual([
        ["6900", 0],
        ["6910", 1],
        ["6920", 1],
        ["7900", 0],
      ]);
    });

    it("keeps a child whose parent is not in the list rather than dropping it", () => {
      const rows = [
        { accountId: "b", code: "7900", parentId: null },
        { accountId: "c", code: "6920", parentId: "missing" },
      ];
      const ordered = treeOrder(rows);
      expect(ordered).toHaveLength(2);
      expect(ordered.every((node) => node.depth === 0)).toBe(true);
    });

    it("marks a parent as having children only when they are present", () => {
      const rows = [
        { accountId: "a", code: "6900", parentId: null },
        { accountId: "b", code: "7900", parentId: null },
        { accountId: "c", code: "6910", parentId: "a" },
      ];
      const byCode = new Map(treeOrder(rows).map((node) => [node.row.code, node.hasChildren]));
      expect(byCode.get("6900")).toBe(true);
      expect(byCode.get("7900")).toBe(false);
    });
  });

  describe("roll-ups", () => {
    it("adds the parent's own figure to its children's", () => {
      const rows = [
        { accountId: "a", code: "6900", parentId: null, amount: money("100.00") },
        { accountId: "b", code: "6910", parentId: "a", amount: money("40.00") },
        { accountId: "c", code: "6920", parentId: "a", amount: money("2.50") },
      ];
      const nodes = amountTree(rows);
      // Parent, its two children, then the roll-up that closes the group —
      // a subtotal printed above the lines it covers reads as a mistake.
      expect(nodes.map((node) => node.row.code)).toEqual(["6900", "6910", "6920", "6900"]);
      expect(nodes.slice(0, 3).every((node) => node.total === null)).toBe(true);
      expect(nodes[3].total?.toFixed(2)).toBe("142.50");
    });

    it("nets a trial-balance roll-up onto one side", () => {
      const rows = [
        { accountId: "a", code: "1000", parentId: null, debit: money("100.00"), credit: money(0) },
        { accountId: "b", code: "1010", parentId: "a", debit: money(0), credit: money("40.00") },
      ];
      const nodes = sidesTree(rows);
      const total = nodes[nodes.length - 1].total!;
      expect(total.debit.toFixed(2)).toBe("60.00");
      expect(total.credit.toFixed(2)).toBe("0.00");
    });

    it("keeps the account types in the order they arrived", () => {
      const rows = [
        { accountId: "a", code: "1000", type: "ASSET", parentId: null, debit: money("5.00"), credit: money(0) },
        { accountId: "b", code: "6900", type: "EXPENSE", parentId: null, debit: money("5.00"), credit: money(0) },
        { accountId: "c", code: "0500", type: "EXPENSE", parentId: null, debit: money("5.00"), credit: money(0) },
      ];
      // Codes would sort 0500 first; the type grouping comes before the codes.
      expect(typedSidesTree(rows).map((node) => node.row.accountId)).toEqual(["a", "c", "b"]);
    });
  });

  describe("the reports regroup without changing a figure", () => {
    it("leaves the P&L section total alone", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);

      await post("2026-03-01", [
        { accountId: parent.id, debit: "100.00" },
        { accountId: child.id, debit: "250.00" },
        { accountId: fixture.code("1000").id, credit: "350.00" },
      ]);

      const pl = await profitAndLoss({
        companyId: fixture.company.id,
        from: new Date("2026-01-01"),
        to: new Date("2026-12-31"),
      });
      const expenses = pl.sections.find((section) => section.key === "EXPENSES")!;

      // The section still adds the account lines, once each.
      expect(expenses.total.toFixed(2)).toBe("350.00");

      const nodes = amountTree(expenses.rows);
      const parentNode = nodes.find(
        (node) => node.row.accountId === parent.id && node.total === null,
      )!;
      expect(parentNode.depth).toBe(0);
      expect(parentNode.row.amount.toFixed(2)).toBe("100.00");
      expect(nodes.find((node) => node.row.accountId === child.id)!.depth).toBe(1);

      // The roll-up comes after the sub-account it covers.
      const rollUpIndex = nodes.findIndex((node) => node.total !== null);
      const childIndex = nodes.findIndex((node) => node.row.accountId === child.id);
      expect(rollUpIndex).toBeGreaterThan(childIndex);
      expect(nodes[rollUpIndex].total?.toFixed(2)).toBe("350.00");
    });

    it("leaves the trial balance in balance", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);

      await post("2026-03-01", [
        { accountId: parent.id, debit: "100.00" },
        { accountId: child.id, debit: "250.00" },
        { accountId: fixture.code("1000").id, credit: "350.00" },
      ]);

      const tb = await trialBalance({
        companyId: fixture.company.id,
        asOf: new Date("2026-12-31"),
      });
      expect(tb.balanced).toBe(true);
      expect(tb.totalDebit.toFixed(2)).toBe("350.00");

      const nodes = typedSidesTree(tb.rows);
      const rollUp = nodes.find((node) => node.total !== null)!;
      expect(rollUp.row.accountId).toBe(parent.id);
      expect(rollUp.total?.debit.toFixed(2)).toBe("350.00");
      expect(nodes.find((node) => node.row.accountId === child.id)!.depth).toBe(1);
    });
  });

  describe("keeping a parent its children still need", () => {
    const rows = [
      { accountId: "p", code: "4100", parentId: null },
      { accountId: "c1", code: "4115", parentId: "p" },
      { accountId: "c2", code: "4116", parentId: "p" },
      { accountId: "other", code: "4200", parentId: null },
    ];

    it("brings back a parent dropped for having no figure of its own", () => {
      // The case every imported chart hits: the parent is a heading, so it
      // has nothing posted to it and the zero filter takes it out — and the
      // children it was grouping lose their subtotal with it.
      const visible = rows.filter((row) => row.accountId !== "p");
      expect(withParentsOfVisible(rows, visible).map((row) => row.code)).toEqual([
        "4100",
        "4115",
        "4116",
        "4200",
      ]);
    });

    it("leaves a parent out when none of its children survived", () => {
      const visible = rows.filter((row) => row.accountId === "other");
      expect(withParentsOfVisible(rows, visible).map((row) => row.code)).toEqual(["4200"]);
    });

    it("returns the same list, untouched, when nothing is missing", () => {
      const visible = rows.slice();
      expect(withParentsOfVisible(rows, visible)).toBe(visible);

      const flat = [{ accountId: "x", code: "4000", parentId: null }];
      expect(withParentsOfVisible(flat, flat)).toBe(flat);
    });

    it("re-adds the parent in chart order, not at the end", () => {
      // The reports sort by code before filtering; a parent appended after its
      // own children reads as a mistake and breaks the roll-up's placement.
      const visible = [
        { accountId: "c2", code: "4116", parentId: "p" },
        { accountId: "other", code: "4200", parentId: null },
      ];
      expect(withParentsOfVisible(rows, visible).map((row) => row.code)).toEqual([
        "4100",
        "4116",
        "4200",
      ]);
    });
  });

  describe("the dropdown labels", () => {
    it("qualifies a sub-account with its parent's name", async () => {
      const parent = await account("6900", "Payroll");
      const child = await account("6910", "Teachers", parent.id);

      const labelled = await withParentNames(fixture.company.id, [
        { id: parent.id, name: "Payroll", parentId: null },
        { id: child.id, name: "Teachers", parentId: parent.id },
      ]);
      expect(labelled.map((row) => row.name)).toEqual(["Payroll", "Payroll:Teachers"]);
    });

    it("returns the list untouched when nothing has a parent", async () => {
      const rows = [{ id: "x", name: "Payroll", parentId: null }];
      expect(await withParentNames(fixture.company.id, rows)).toBe(rows);
    });
  });
});
