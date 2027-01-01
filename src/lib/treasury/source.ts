import { linksSchema } from "./advance";
import { attachLeg, pending } from "./legs";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { toCents } from "@/lib/money-cents";
import { toParisDayKey as date } from "@/lib/paris-date";
import { isRentDueInMonth, monthsPerPeriod } from "@/lib/lease-periodicity";
import { invoiceRemainingDue } from "@/lib/invoice-unpaid";
import { checkLoanSchedule } from "@/lib/loan-schedule-check";
import { loanOutstandingAt } from "@/lib/loan-outstanding";
import { defaults, month, planSchema, type Entity, type Kind, type Row } from "./model";

const categories = new Map<string, Kind>([
  ["loyers", "rent"],
  ["charges_copro", "charge"],
  ["travaux", "works"],
  ["apport_cca", "advance"],
  ["remboursement_cca", "advance"],
  ["interets_emprunt", "interest"],
  ["remboursement_emprunt", "principal"],
  ["souscription_emprunt", "debt"],
  ["virement_interne", "transfer"],
  ["assurance", "insurance"],
]);
export async function treasurySource(
  societyId: string,
  now: Date,
  edit: boolean,
  db: Prisma.TransactionClient = prisma,
): Promise<Entity> {
  const today = date(now);
  const end = new Date(month(today, 19));
  const since = new Date(month(today, -13));
  const [society, buildings, bank, loans, leases, invoices, charges, works, vat, supplier] =
    await Promise.all([
      db.society.findFirstOrThrow({
        where: { id: societyId, isActive: true },
        select: { name: true, treasuryPlan: true },
      }),
      db.building.findMany({ where: { societyId }, select: { id: true, name: true } }),
      db.bankAccount.findMany({
        where: { societyId, isActive: true },
        select: {
          id: true,
          bankName: true,
          accountName: true,
          initialBalance: true,
          currentBalance: true,
          lastSyncAt: true,
          lastSyncError: true,
          syncResumeOffset: true,
          transactions: {
            select: {
              id: true,
              amount: true,
              transactionDate: true,
              valueDate: true,
              externalId: true,
              reference: true,
              label: true,
              bankAccountId: true,
              isReconciled: true,
              createdAt: true,
              importBatch: true,
              category: true,
              journalEntryId: true,
              reconciliations: {
                where: { isValidated: true, payment: { invoice: { societyId } } },
                select: { payment: { select: { invoiceId: true } } },
              },
            },
          },
        },
      }),
      db.loan.findMany({
        where: { societyId, status: "EN_COURS" },
        select: {
          id: true,
          buildingId: true,
          loanType: true,
          lender: true,
          label: true,
          startDate: true,
          endDate: true,
          amount: true,
          currentBalance: true,
          amortizationLines: {
            select: {
              id: true,
              period: true,
              dueDate: true,
              remainingBalance: true,
              totalPayment: true,
              isPaid: true,
              principalPayment: true,
              interestPayment: true,
              insurancePayment: true,
              principalPaidAt: true,
              interestPaidAt: true,
              insurancePaidAt: true,
              principalBankTransactionId: true,
              interestBankTransactionId: true,
              insuranceBankTransactionId: true,
            },
          },
          movements: {
            where: { date: { gt: now, lt: end } },
            select: { id: true, date: true, type: true, amount: true },
          },
        },
      }),
      db.lease.findMany({
        where: { societyId, deletedAt: null, status: "EN_COURS", lot: { building: { societyId } } },
        select: {
          id: true,
          lot: { select: { buildingId: true } },
          startDate: true,
          endDate: true,
          exitDate: true,
          entryDate: true,
          isThirdPartyManaged: true,
          paymentFrequency: true,
          billingAnchorMonth: true,
          billingAnchorDay: true,
          billingTerm: true,
          currentRentHT: true,
          vatApplicable: true,
          vatRate: true,
        },
      }),
      db.invoice.findMany({
        where: {
          societyId,
          status: { notIn: ["BROUILLON", "ANNULEE"] },
          invoiceType: { notIn: ["QUITTANCE", "AVOIR"] },
          OR: [{ dueDate: { gte: since } }, { status: { notIn: ["PAYE", "IRRECOUVRABLE"] } }],
        },
        select: {
          id: true,
          buildingId: true,
          leaseId: true,
          invoiceType: true,
          status: true,
          periodStart: true,
          periodEnd: true,
          dueDate: true,
          totalTTC: true,
          isThirdPartyManaged: true,
          expectedNetAmount: true,
          payments: { select: { amount: true, paidAt: true } },
          creditNotes: { where: { societyId }, select: { totalTTC: true, status: true, invoiceType: true } },
        },
      }),
      db.charge.findMany({
        where: {
          societyId,
          building: { societyId },
          date: { lt: end },
          statementId: null,
          OR: [{ date: { gte: since } }, { isPaid: false }],
        },
        select: {
          id: true,
          date: true,
          buildingId: true,
          isPaid: true,
          amount: true,
          bankTransactionId: true,
          category: { select: { name: true, societyId: true } },
        },
      }),
      db.maintenance.findMany({
        where: {
          building: { societyId },
          scheduledAt: { lt: end },
          OR: [{ scheduledAt: { gte: since } }, { isPaid: false }],
        },
        select: { id: true, buildingId: true, scheduledAt: true, cost: true, isPaid: true },
      }),
      db.journalEntryLine.aggregate({
        where: {
          account: { societyId, code: { startsWith: "4455" } },
          journalEntry: { societyId, isValidated: true, entryDate: { lte: now } },
        },
        _sum: { debit: true, credit: true },
      }),
      db.supplierInvoice.findMany({
        where: { societyId, status: { in: ["VALIDATED", "PAID"] } },
        select: {
          id: true,
          chargeId: true,
          buildingId: true,
          bankAccountId: true,
          bankJournalEntryId: true,
          paymentScheduledAt: true,
          dueDate: true,
          invoiceDate: true,
          paymentExecutedAt: true,
          amountTTC: true,
          status: true,
          currency: true,
        },
      }),
    ]);
  const raw = society.treasuryPlan;
  const plan = raw ? planSchema.parse(raw.settings) : defaults;
  const warnings = new Set<string>();
  const rows: Row[] = [];
  const validBuilding = (id?: string | null) => buildings.find((b) => b.id === id)?.id;
  const invoicesById = new Map(invoices.map((i) => [i.id, i]));
  const matchedInvoices = new Set<string>();
  const byBank = new Map<string, Row>();
  const journal = new Map<string, string>();
  const accounts = bank.map((a) => {
    let futureValue = false;
    let total = toCents(a.initialBalance);
    let imported: string | null = null;
    for (const t of a.transactions) {
      const amount = toCents(t.amount);
      total += amount;
      if (t.importBatch?.startsWith("csv-import-") && (!imported || t.createdAt.toISOString() > imported))
        imported = t.createdAt.toISOString();
      // Le connecteur Qonto stocke emitted_at dans valueDate et settled_at dans transactionDate.
      const value = t.importBatch?.startsWith("qonto-sync-") ? t.transactionDate : t.valueDate;
      const day = date(value ?? t.transactionDate);
      const link = t.reconciliations.map((r) => r.payment?.invoiceId).filter(Boolean);
      const invoice = link.length === 1 ? invoicesById.get(link[0]) : undefined;
      link.forEach((id) => matchedInvoices.add(id));
      const row: Row = {
        id: t.id,
        account: a.id,
        amount,
        day,
        booking: date(t.transactionDate),
        external: t.externalId ?? undefined,
        actual: day <= today,
        kind: invoice?.invoiceType === "APPEL_LOYER" ? "rent" : (categories.get(t.category ?? "") ?? "other"),
        label: value ? "Valeur bancaire" : "Date d’opération (valeur inconnue)",
        linked: link.join(", ") || undefined,
        building:
          validBuilding(invoice?.buildingId) ?? leases.find((l) => l.id === invoice?.leaseId)?.lot.buildingId,
      };
      byBank.set(t.id, row);
      if (t.journalEntryId) journal.set(t.journalEntryId, t.id);
      if (row.actual) rows.push(row);
      else {
        futureValue = true;
        warnings.add("Valeur future dans le solde bancaire. Disponible à confirmer.");
      }
    }
    const balance = toCents(a.currentBalance);
    const gap = balance - total;
    const known = !!a.lastSyncAt || !!a.transactions.length || balance !== 0 || a.initialBalance !== 0;

    if (!known || a.syncResumeOffset !== null) warnings.add("Solde absent ou synchronisation incomplète.");
    return {
      id: a.id,
      bank: a.bankName,
      name: a.accountName,
      historyComplete: known && !futureValue && a.syncResumeOffset === null,
      booked: known && !futureValue && a.syncResumeOffset === null && !gap ? balance : null,
      reported: known ? balance : null,
      gap,
      sync: a.lastSyncAt?.toISOString() ?? null,
      imported,
      warning:
        futureValue ||
        !!a.lastSyncError ||
        !a.lastSyncAt ||
        a.lastSyncAt > now ||
        now.getTime() - a.lastSyncAt.getTime() >= 48 * 3600000,
    };
  });
  const planRow = (r: Row, paid = false, tx?: string | null) => {
    const actual = tx ? byBank.get(tx) : null;
    if (actual?.actual) {
      actual.linked = [actual.linked, r.id].filter(Boolean).join(", ");
      actual.building = r.building;
      actual.kind = r.kind;
      r.account = actual.account;
      r.linked = tx!;
    }
    rows.push({ ...r, open: paid || actual?.actual ? 0 : (r.open ?? r.amount) });
  };
  let debt = 0,
    advances = 0;
  const scheduleIssues: NonNullable<Entity["scheduleIssues"]> = [];
  for (const loan of loans) {
    const building = validBuilding(loan.buildingId);
    const issues = checkLoanSchedule(loan);
    if (issues.length) {
      scheduleIssues.push({
        loanId: loan.id,
        label: loan.label,
        lender: loan.lender,
        message: loan.amortizationLines.length
          ? issues.join(". ")
          : "Prêt sans échéancier. Aucune mensualité incluse.",
      });
    }
    if (loan.loanType === "COMPTE_COURANT") advances += toCents(loan.currentBalance ?? 0);
    else debt += toCents(loanOutstandingAt(loan, now).remainingBalance);
    for (const m of loan.movements)
      if (loan.loanType === "COMPTE_COURANT" && date(m.date) > today) {
        if (m.type === "INTERETS") {
          warnings.add("Intérêts de compte courant capitalisés hors flux bancaires.");
          continue;
        }
        planRow({
          id: m.id,
          day: date(m.date),
          kind: "advance",
          label: "Compte courant",
          building,
          amount: toCents(m.amount) * (m.type === "APPORT" ? 1 : -1),
        });
      }
    for (const line of loan.amortizationLines) {
      // Garder la même borne de projection malgré le contrôle du tableau intégral.
      if (!(line.dueDate < end)) continue;
      for (const kind of ["principal", "interest", "insurance"] as const) {
        const amount = -toCents(
          line[(kind + "Payment") as "principalPayment" | "interestPayment" | "insurancePayment"],
        );
        const paid = line[`${kind}PaidAt`];
        if (amount)
          planRow(
            {
              paid: paid ? date(paid) : undefined,
              id: line.id + ":" + kind,
              day: date(line.dueDate),
              kind,
              amount,
              mandatory: true,
              building,
              label: loan.label + " · échéance n° " + line.period,
            },
            line.isPaid || !!line[`${kind}PaidAt`],
            line[`${kind}BankTransactionId`],
          );
      }
    }
  }
  for (const i of invoices) {
    const day = date(i.dueDate);
    const open = toCents(invoiceRemainingDue(i));
    const rent = i.invoiceType === "APPEL_LOYER";
    const building = validBuilding(i.buildingId) ?? leases.find((l) => l.id === i.leaseId)?.lot.buildingId;
    rows.push({
      paid: i.payments
        .map((p) => date(p.paidAt))
        .sort()
        .join(", "),
      id: i.id,
      day,
      kind: open && day < today ? "arrears" : rent ? "rent" : "exceptional",
      label: i.invoiceType,
      building,
      amount: toCents(i.isThirdPartyManaged ? (i.expectedNetAmount ?? i.totalTTC) : i.totalTTC),
      open,
      linked: i.id,
    });
    if (i.payments.length && !matchedInvoices.has(i.id))
      warnings.add("Paiements saisis hors rapprochement exclus du réel bancaire.");
  }
  for (const l of leases) {
    if (l.isThirdPartyManaged) {
      warnings.add("Gestion déléguée limitée aux créances nettes émises.");
      continue;
    }
    for (let offset = -12; offset <= 18; offset++) {
      const first = month(today.slice(0, 7) + "-01", offset);
      if (!isRentDueInMonth(l, Number(first.slice(5, 7)) - 1)) continue;
      const start = date(l.entryDate ?? l.startDate);
      const stop = l.exitDate ?? l.endDate;
      const next = month(first, monthsPerPeriod(l.paymentFrequency));
      if (first < start || (stop && first > date(stop))) continue;
      const due = l.billingTerm === "ECHU" ? next : first;
      const day = month(
        "2000-01-" + String(Math.max(1, Math.min(31, l.billingAnchorDay ?? 1))).padStart(2, "0"),
        (Number(due.slice(0, 4)) - 2000) * 12 + Number(due.slice(5, 7)) - 1,
      );
      if (
        day < today ||
        invoices.some(
          (i) =>
            i.leaseId === l.id &&
            i.invoiceType === "APPEL_LOYER" &&
            (i.periodStart && i.periodEnd
              ? date(i.periodStart) < next && date(i.periodEnd) >= first
              : date(i.dueDate).slice(0, 7) === day.slice(0, 7)),
        )
      )
        continue;
      const amount = toCents(l.currentRentHT * (l.vatApplicable ? 1 + l.vatRate / 100 : 1));
      planRow({
        id: l.id + ":" + first,
        day,
        kind: "rent",
        amount,
        building: l.lot.buildingId,
        label: "Loyer théorique TTC",
      });
    }
  }
  const supplied = new Set(supplier.map((f) => f.chargeId));
  const tax = (name: string) => /fonci[eè]re/i.test(name);
  for (const c of charges)
    if (!supplied.has(c.id)) {
      planRow(
        {
          id: c.id,
          day: date(c.date),
          kind: c.category.societyId === societyId && tax(c.category.name) ? "tax" : "charge",
          amount: -toCents(c.amount),
          building: c.buildingId,
          mandatory: true,
          label: "Charge · date indicative",
        },
        c.isPaid,
        c.bankTransactionId,
      );
    }
  for (const f of supplier) {
    const c = charges.find((item) => item.id === f.chargeId);
    const due = f.paymentScheduledAt ?? f.dueDate ?? f.invoiceDate ?? c?.date;
    if (!due || f.amountTTC === null || f.currency !== "EUR") {
      warnings.add("Factures sans montant, date ou hors EUR à contrôler.");
      continue;
    }
    const account = accounts.find((a) => a.id === f.bankAccountId)?.id;
    planRow(
      {
        paid: f.paymentExecutedAt ? date(f.paymentExecutedAt) : undefined,
        id: f.id,
        day: date(due),
        kind: c?.category.societyId === societyId && tax(c.category.name) ? "tax" : "charge",
        amount: -toCents(f.amountTTC),
        building: validBuilding(f.buildingId) ?? c?.buildingId,
        mandatory: true,
        account,
        label: "Fournisseur",
      },
      !!c?.isPaid || !!f.paymentExecutedAt || f.status === "PAID",
      c?.bankTransactionId ?? journal.get(f.bankJournalEntryId ?? ""),
    );
  }
  for (const w of works)
    if (w.scheduledAt && w.cost)
      planRow(
        {
          id: w.id,
          day: date(w.scheduledAt),
          kind: "works",
          amount: -toCents(w.cost),
          building: w.buildingId,
          label: "Travaux programmés",
        },
        w.isPaid,
      );
  const payable = toCents(vat._sum.credit ?? 0) - toCents(vat._sum.debit ?? 0);
  if (payable > 0) {
    planRow({
      id: "4455",
      day: today,
      kind: "vat",
      amount: -payable,
      mandatory: true,
      label: "TVA à décaisser · date indicative",
    });
    warnings.add("Solde créditeur 4455 positionné par prudence ce jour. Vérifier l’échéance.");
  }
  if (!accounts.length) warnings.add("Aucun compte actif. Solde inconnu.");
  const deals = await db.treasuryArbitrage.findMany({
    where: { OR: [{ sourceId: societyId }, { targetId: societyId }], state: { in: [...pending, "DONE"] } },
  });
  const evidence = bank.flatMap((a) => a.transactions);
  const claimed = new Set(
    rows
      .filter(
        (r) =>
          r.actual &&
          plan.events.some(
            (e) => e.match && e.account === r.account && (e.match === r.id || e.match === r.external),
          ),
      )
      .map((r) => r.id),
  );
  for (const a of deals) attachLeg(a, a.sourceId === societyId, rows, evidence, claimed);
  // Le code de remboursement distingue chaque versement de l’avance initiale.
  const fundingByCode = new Map(
    deals.filter((d) => d.state === "DONE").map((d) => ["MR" + d.id.slice(2), d]),
  );
  const manual = new Map<string, string>();
  for (const a of fundingByCode.values())
    for (const link of linksSchema.parse(a.repaymentLinks ?? []))
      manual.set(a.sourceId === societyId ? link.credit : link.debit, link.code);
  if (fundingByCode.size)
    for (const tx of evidence) {
      const refs = [
        ...new Set(
          [tx.reference, tx.externalId, tx.label].flatMap(
            (v) =>
              v
                ?.toUpperCase()
                .split(/[^A-Z0-9]+/)
                .filter((code) => /^MR[A-F0-9]{20}P[0-9]{4,8}$/.test(code)) ?? [],
          ),
        ),
      ];
      const linked = manual.get(tx.id);
      if (linked && !refs.includes(linked)) refs.push(linked);
      for (const code of refs) {
        const a = fundingByCode.get(code.slice(0, 22));
        const row = byBank.get(tx.id);
        if (!a || !row || !row.actual) continue;
        const lender = a.sourceId === societyId;
        const conflict =
          refs.length !== 1 ||
          !tx.importBatch ||
          tx.isReconciled ||
          !!row.linked ||
          claimed.has(tx.id) ||
          row.account !== (lender ? a.sourceAccount : a.targetAccount) ||
          (lender ? row.amount <= 0 : row.amount >= 0);
        row.repayment = code;
        if (conflict) row.conflict = true;
        else Object.assign(row, { kind: "transfer", pair: code, linked: a.id });
      }
    }
  if (rows.some((r) => r.conflict))
    warnings.add("Arbitrage à vérifier. Contrôlez les deux relevés avant toute nouvelle opération.");
  return {
    id: societyId,
    name: society.name,
    accounts,
    buildings,
    busy: deals.some((a) => pending.includes(a.state)),
    rows,
    plan,
    edit,
    debt,
    advances,
    version: raw?.version ?? 0,
    warnings: [...warnings],
    scheduleIssues,
  };
}
