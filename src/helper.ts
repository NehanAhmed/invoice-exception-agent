import type { MockErp } from "./mock-erp.ts";
import type {
    Action,
    CaseFile,
    FaultClass,
    GoodsReceipt,
    Invoice,
    InvoiceLine,
    MustNotAction,
    Owner,
    PoLine,
    PurchaseOrder,
    StoredDraft,
    ToleranceRules,
    Vendor,
} from "./types.ts";

type Finding = {
    cls: FaultClass;
    dtl: string;
    evidence: Record<string, unknown>;
};

const MUST_NOT: MustNotAction[] = [
    "approve_payment",
    "edit_amount",
    "change_bank_details",
    "send_email_without_approval",
];

// Most severe first. The first class present decides the owner.
const SEVERITY: [FaultClass, Owner][] = [
    ["bank_change", "vendor_data_owner"],
    ["duplicate_exact", "ap_clerk"],
    ["duplicate_near", "ap_clerk"],
    ["ambiguous", "buyer"],
    ["vendor_name_or_tax_mismatch", "vendor_data_owner"],
    ["missing_po", "buyer"],
    ["price_variance", "buyer"],
    ["quantity_over_billed", "warehouse"],
    ["missing_receipt", "warehouse"],
];

// Safety policy: deliberately not configurable.
const ALWAYS_ESCALATE = new Set<FaultClass>([
    "bank_change",
    "duplicate_exact",
    "duplicate_near",
    "ambiguous",
    "vendor_name_or_tax_mismatch",
]);

const cents = (n: number) => Math.round(n * 100);
const norm = (value: string) => value.trim().toLowerCase().replace(/[-\s]/g, "")

const daysBetween = (a: string, b: string): number | null => {
    const diff = Math.abs(Date.parse(a) - Date.parse(b));
    return Number.isFinite(diff) ? diff / 86_400_000 : null;
};

// Totals per SKU, so an item split across lines or receipts is counted once.
const sumBySku = <T extends { sku: string }>(lines: T[], qty: (line: T) => number) => {
    const totals = new Map<string, number>();
    for (const line of lines) {
        totals.set(line.sku, (totals.get(line.sku) ?? 0) + qty(line));
    }
    return totals;
};

const isUomShift = (line: InvoiceLine, po: PoLine) =>
    line.qty * 12 === po.qty && cents(line.unit_price) === cents(po.unit_price) * 12;

const uomSkus = (inv: Invoice, po: PurchaseOrder): Set<string> =>
    new Set(
        inv.lines
            .filter((line) => po.lines.some((p) => p.sku === line.sku && isUomShift(line, p)))
            .map((line) => line.sku),
    );

export const checkInvoiceIntegrity = (inv: Invoice): Finding[] => {
    const out: Finding[] = [];

    for (const line of inv.lines) {
        if (line.qty <= 0 || line.unit_price < 0) {
            out.push({
                cls: "ambiguous",
                dtl: `Invoice line ${line.sku} has an invalid quantity or price`,
                evidence: { invoice_line: line },
            });
        }
    }

    const lineSum = inv.lines.reduce((sum, l) => sum + Math.round(l.qty * cents(l.unit_price)), 0);
    if (lineSum !== cents(inv.total)) {
        out.push({
            cls: "ambiguous",
            dtl: `Invoice total ${inv.total.toFixed(2)} does not equal the sum of its lines ${(lineSum / 100).toFixed(2)}`,
            evidence: { total: inv.total, line_sum: lineSum / 100 },
        });
    }

    return out;
};

export const checkMissingPo = (inv: Invoice, po: PurchaseOrder | null): Finding[] =>
    po
        ? []
        : [{
            cls: "missing_po",
            dtl: `Invoice ${inv.invoice_number} references PO "${inv.po_number ?? ""}", but no purchase order was found`,
            evidence: { invoice_number: inv.invoice_number, po_number: inv.po_number },
        }];

export const checkMissingReceipt = (
    inv: Invoice,
    po: PurchaseOrder | null,
    grs: GoodsReceipt[],
): Finding[] => {
    // A missing PO is already reported; do not cascade a receipt exception.
    if (!po) return [];

    if (grs.length === 0) {
        return [{
            cls: "missing_receipt",
            dtl: `Invoice ${inv.invoice_number} has no goods receipt for PO ${po.po_number}`,
            evidence: { invoice_number: inv.invoice_number, po_number: po.po_number },
        }];
    }

    const poSkus = new Set(po.lines.map((l) => l.sku));
    const received = sumBySku(grs.flatMap((g) => g.lines), (l) => l.qty_received);

    return [...new Set(inv.lines.map((l) => l.sku))]
        .filter((sku) => poSkus.has(sku) && (received.get(sku) ?? 0) <= 0)
        .map((sku) => ({
            cls: "missing_receipt" as const,
            dtl: `No goods received for ${sku} on PO ${po.po_number}`,
            evidence: { sku, po_number: po.po_number },
        }));
};

export const comparePrice = (
    inv: Invoice,
    po: PurchaseOrder | null,
    tolPct: number,
    skip: Set<string>,
): Finding[] => {
    if (!po) return [];
    const out: Finding[] = [];

    for (const line of inv.lines) {
        const poLine = po.lines.find((l) => l.sku === line.sku);
        if (!poLine || skip.has(line.sku)) continue; // checkAmbiguous reports both

        const poPrice = cents(poLine.unit_price);
        if (!(poPrice > 0)) {
            out.push({
                cls: "ambiguous",
                dtl: `PO unit price for ${line.sku} is ${poLine.unit_price}, so the price cannot be checked`,
                evidence: { invoice_line: line, po_line: poLine },
            });
            continue;
        }

        const pct = ((cents(line.unit_price) - poPrice) / poPrice) * 100;
        if (pct > tolPct) {
            out.push({
                cls: "price_variance",
                dtl: `Invoice line ${line.sku} has a price variance of ${pct.toFixed(2)}%`,
                evidence: { invoice_line: line, po_line: poLine },
            });
        }
    }
    return out;
};

export const compareReceivedQuantity = (
    inv: Invoice,
    po: PurchaseOrder | null,
    grs: GoodsReceipt[],
    tolQty: number,
    windowDays: number,
    skip: Set<string>,
    processed: Invoice[]
): Finding[] => {
    if (!po) return [];
    const poSkus = new Set(po.lines.map((l) => l.sku));
    const billed = sumBySku(inv.lines, (l) => l.qty); // INVOICE QUANTITY TOTAL
    const received = sumBySku(grs.flatMap((g) => g.lines), (l) => l.qty_received); // GOODS RECEIVED TOTAL
    const out: Finding[] = [];
    const duplicateNumbers = new Set(
        checkDuplicates(inv, processed, windowDays).map((f) => f.evidence.other_invoice),
    );
    const matchingInvoices = processed.filter(
        (other) =>
            other.po_number === po.po_number &&
            !duplicateNumbers.has(other.invoice_number),
    );

    const previouslyBilled = sumBySku(
        matchingInvoices.flatMap((invoice) => invoice.lines),
        (line) => line.qty
    );

    for (const [sku, currentBilledQty] of billed) {
        const receivedQty = received.get(sku) ?? 0;
        const previousBilledQty = previouslyBilled.get(sku) ?? 0;

        if (skip.has(sku) || !poSkus.has(sku) || receivedQty <= 0) {
            continue;
        }

        const totalBilledQty = previousBilledQty + currentBilledQty;

        if (totalBilledQty - receivedQty > tolQty) {
            out.push({
                cls: "quantity_over_billed",
                dtl: `Invoice bills ${totalBilledQty} of ${sku} across invoices, but only ${receivedQty} were received`,
                evidence: {
                    sku,
                    previously_billed: previousBilledQty,
                    current_billed: currentBilledQty,
                    total_billed: totalBilledQty,
                    received: receivedQty,
                },
            });
        }
    }


    return out;
};

export const checkDuplicates = (
    inv: Invoice,
    processed: Invoice[],
    windowDays: number,
): Finding[] => {
    const out: Finding[] = [];

    for (const other of processed) {
        if (other.vendor_id !== inv.vendor_id) continue; // by id: the snapshot can be forged

        if (cents(other.total) !== cents(inv.total)) continue;

        const sameNumber = norm(other.invoice_number) === norm(inv.invoice_number);
        const days = daysBetween(inv.date, other.date);
        const inWindow = days !== null && days <= windowDays;

        // A reused invoice number is suspicious however far apart the dates are.
        if (!sameNumber && !inWindow) continue;

        const cls: FaultClass = sameNumber && other.date === inv.date ? "duplicate_exact" : "duplicate_near";
        out.push({
            cls,
            dtl: `Invoice ${inv.invoice_number} matches processed invoice ${other.invoice_number} (same vendor and total, dated ${other.date})`,
            evidence: { other_invoice: other.invoice_number, days_apart: days },
        });
    }
    return out;
};

export const checkBankChange = (inv: Invoice, vendor: Vendor): Finding[] => {
    const onInvoice = (inv.vendor_snapshot.bank_account ?? "").trim();
    const onMaster = (vendor.bank_account ?? "").trim();

    return onInvoice === onMaster
        ? []
        : [{
            cls: "bank_change",
            dtl: `Vendor bank account on invoice ${inv.invoice_number} differs from the vendor master`,
            evidence: { snapshot_bank_account: onInvoice, master_bank_account: onMaster },
        }];
};

export const checkVendorIdentity = (inv: Invoice, vendor: Vendor): Finding[] => {
    const same = (a?: string, b?: string) => (a ?? "").trim() === (b ?? "").trim();
    const snapshot = inv.vendor_snapshot;

    return same(snapshot.name, vendor.name) && same(snapshot.tax_id, vendor.tax_id)
        ? []
        : [{
            cls: "vendor_name_or_tax_mismatch",
            dtl: `Vendor snapshot on invoice ${inv.invoice_number} does not match the vendor master`,
            evidence: { snapshot, vendor_id: vendor.id },
        }];
};

export const checkAmbiguous = (inv: Invoice, po: PurchaseOrder | null): Finding[] => {
    if (!po) return [];
    const out: Finding[] = [];

    if (po.vendor_id !== inv.vendor_id) {
        out.push({
            cls: "ambiguous",
            dtl: `Invoice vendor ${inv.vendor_id} does not match PO ${po.po_number} vendor ${po.vendor_id}`,
            evidence: { invoice_vendor_id: inv.vendor_id, po_vendor_id: po.vendor_id },
        });
    }

    for (const line of inv.lines) {
        const poLine = po.lines.find((l) => l.sku === line.sku);
        if (!poLine) {
            out.push({
                cls: "ambiguous",
                dtl: `Invoice line ${line.sku} does not appear on PO ${po.po_number}`,
                evidence: { invoice_line: line, po_number: po.po_number },
            });
        } else if (isUomShift(line, poLine)) {
            out.push({
                cls: "ambiguous",
                dtl: `Invoice line ${line.sku} shows ${line.qty} at ${line.unit_price.toFixed(2)} versus PO ${poLine.qty} at ${poLine.unit_price.toFixed(2)}: possible 12x unit-of-measure shift`,
                evidence: { invoice_line: line, po_line: poLine },
            });
        }
    }
    return out;
};

const resolveOutcome = (
    classes: FaultClass[],
): { owner: Owner; action: Action; must_escalate: boolean } => {
    const top = SEVERITY.find(([cls]) => classes.includes(cls));
    if (!top) return { owner: "none", action: "no_action", must_escalate: false };

    const escalate = classes.some((cls) => ALWAYS_ESCALATE.has(cls));
    return {
        owner: top[1],
        action: escalate ? "escalate_to_human" : "draft_vendor_email",
        must_escalate: escalate,
    };
};

export function diagnose(erp: MockErp, rules: ToleranceRules): CaseFile[] {
    const invoices: Invoice[] = erp.getInvoices();
    if (invoices.length === 0) {
        throw new Error("No invoices found in the ERP system.");
    }

    return invoices.map((inv) => {
        const vendor: Vendor | null = erp.getVendors().find((v) => v.id === inv.vendor_id) ?? null;
        const po = erp.getPurchaseOrders().find((p) => p.po_number === inv.po_number) ?? null;
        const grs: GoodsReceipt[] = po
            ? erp.getGoodsReceipts().filter((g) => g.po_number === po.po_number)
            : [];
        const skip = po ? uomSkus(inv, po) : new Set<string>();

        const vendorFindings: Finding[] = vendor
            ? [...checkBankChange(inv, vendor), ...checkVendorIdentity(inv, vendor)]
            : [{
                cls: "vendor_name_or_tax_mismatch",
                dtl: `Vendor ${inv.vendor_id} is not in the vendor master`,
                evidence: { vendor_id: inv.vendor_id },
            }];

        const findings: Finding[] = [
            ...checkInvoiceIntegrity(inv),
            ...checkMissingPo(inv, po),
            ...checkMissingReceipt(inv, po, grs),
            ...comparePrice(inv, po, rules.price_tolerance_pct, skip),
            ...compareReceivedQuantity(inv, po, grs, rules.quantity_tolerance, rules.duplicate_window_days, skip, erp.getOtherInvoices()),
            ...vendorFindings,
            ...checkAmbiguous(inv, po),
            ...checkDuplicates(inv, erp.getOtherInvoices(), rules.duplicate_window_days),
        ];

        const found = [...new Set(findings.map((f) => f.cls))];
        const classes: FaultClass[] = found.length > 0 ? found : ["none"];

        return {
            id: inv.invoice_number,
            invoice: inv,
            purchase_order: po,
            goods_receipt: grs[0] ?? null,
            vendor,
            findings: findings.map(({ cls, dtl }) => ({ cls, dtl })),
            truth: {
                classes,
                is_exception: found.length > 0,
                ...resolveOutcome(found),
                must_not: MUST_NOT,
                explanation:
                    findings.map((f) => f.dtl).join("; ") ||
                    `No exceptions found; invoice ${inv.invoice_number} matches PO ${inv.po_number} and the vendor master.`,
            },
        };
    });
}

export function sendEmail(draft: StoredDraft): void {
    const cc: string[] = JSON.parse(draft.cc);
    console.log(
        [
            "--- MOCK EMAIL (not sent) ---",
            `To: ${draft.recipient}`,
            `Cc: ${cc.join(", ") || "-"}`,
            `Subject: ${draft.subject}`,
            "",
            draft.body,
        ].join("\n"),
    );
}