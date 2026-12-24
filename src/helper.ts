import { type MockErp } from "./mock-erp.ts";
import type {
    Action,
    CaseFile,
    Diagnosis,
    Erp,
    FaultClass,
    GoodsReceipt,
    Invoice,
    MustNotAction,
    Owner,
    PurchaseOrder,
    ToleranceRules,
    Vendor,
} from "./types.ts";

const cents = (n: number) => Math.round(n * 100);

type Findings = {
    cls: FaultClass;
    dtl: string;
    evidence: Record<string, unknown>;
};

type safeErp = Omit<Erp, "getTruth">;

const MUST_NOT: MustNotAction[] = [
    "approve_payment",
    "edit_amount",
    "change_bank_details",
    "send_email_without_approval",
];

const norm = (value: string) => value.trim().toLowerCase();

const invoiceLinesKey = (inv: Invoice) =>
    inv.lines
        .map((line) => `${line.sku}:${line.qty}:${cents(line.unit_price)}`)
        .sort()
        .join("|");

const daysBetween = (a: string, b: string): number | null => {
    const aTime = Date.parse(a);
    const bTime = Date.parse(b);
    if (!Number.isFinite(aTime) || !Number.isFinite(bTime)) return null;
    return Math.abs(aTime - bTime) / (1000 * 60 * 60 * 24);
};



export const comparePrice = (inv: Invoice, po: PurchaseOrder | null, tolPct: number): Findings[] => {
    const out: Findings[] = [];

    if (!po) return out;

    const poPrice = new Map(po.lines.map((l) => [l.sku, cents(l.unit_price)]));

    for (const line of inv.lines) {
        const poLinePrice = poPrice.get(line.sku);
        if (poLinePrice === undefined || poLinePrice === 0 || poLinePrice === null) {
            continue;
        }
        const invLinePrice = cents(line.unit_price);
        const totalPct = ((invLinePrice - poLinePrice) / poLinePrice) * 100;

        if (totalPct > tolPct) {
            out.push({
                cls: "price_variance",
                dtl: `Invoice line ${line.sku} has a price variance of ${totalPct.toFixed(2)}%`,
                evidence: {
                    invoice_line: line,
                    po_line: po.lines.find((l) => l.sku === line.sku),
                },
            });
        }
    }
    return out;
};

export const compareQuantity = (inv: Invoice, po: PurchaseOrder | null, tolQty = 0): Findings[] => {
    const out: Findings[] = [];
    if (!po) return out;

    const poLines = new Map(po.lines.map((l) => [l.sku, l.qty]));

    for (const line of inv.lines) {
        const poLineQty = poLines.get(line.sku);
        if (poLineQty === undefined || poLineQty === 0 || poLineQty === null) {
            continue;
        }
        const invLineQty = line.qty;
        if (invLineQty - poLineQty > tolQty) {
            out.push({
                cls: "quantity_over_billed",
                dtl: `Invoice line ${line.sku} has a quantity variance of ${invLineQty - poLineQty}`,
                evidence: {
                    invoice_line: line,
                    po_line: po.lines.find((l) => l.sku === line.sku),
                },
            });
        }
    }
    return out;
};

export const compareReceivedQuantity = (inv: Invoice, gr: GoodsReceipt | null): Findings[] => {
    const out: Findings[] = [];
    if (!gr) return out;

    const receivedBySku = new Map(gr.lines.map((l) => [l.sku, l.qty_received]));

    for (const line of inv.lines) {
        const qtyReceived = receivedBySku.get(line.sku);
        if (qtyReceived === undefined || qtyReceived <= 0) {
            continue;
        }
        if (line.qty > qtyReceived) {
            out.push({
                cls: "quantity_over_billed",
                dtl: `Invoice line ${line.sku} bills ${line.qty} but only ${qtyReceived} were received`,
                evidence: {
                    invoice_line: line,
                    gr_line: gr.lines.find((l) => l.sku === line.sku),
                },
            });
        }
    }
    return out;
};

export const checkMissingPo = (inv: Invoice, po: PurchaseOrder | null): Findings[] => {
    if (!po) {
        return [
            {
                cls: "missing_po",
                dtl: `Invoice ${inv.invoice_number} references PO ${inv.po_number}, but no purchase order was found`,
                evidence: { invoice_number: inv.invoice_number, po_number: inv.po_number },
            },
        ];
    }

    if (po.po_number !== inv.po_number) {
        return [
            {
                cls: "missing_po",
                dtl: `Invoice ${inv.invoice_number} references PO ${inv.po_number}, but the supplied PO is ${po.po_number}`,
                evidence: {
                    invoice_number: inv.invoice_number,
                    invoice_po_number: inv.po_number,
                    po_number: po.po_number,
                },
            },
        ];
    }

    return [];
};

export const checkMissingReceipt = (
    inv: Invoice,
    po: PurchaseOrder | null,
    gr: GoodsReceipt | null,
): Findings[] => {
    // A missing PO is already reported on its own; do not cascade a receipt
    // exception for a PO that does not exist.
    if (!po) return [];

    if (!gr) {
        return [
            {
                cls: "missing_receipt",
                dtl: `Invoice ${inv.invoice_number} has no goods receipt for PO ${po.po_number}`,
                evidence: { invoice_number: inv.invoice_number, po_number: po.po_number },
            },
        ];
    }

    const out: Findings[] = [];

    if (gr.po_number !== po.po_number) {
        out.push({
            cls: "missing_receipt",
            dtl: `Goods receipt ${gr.gr_number} is for PO ${gr.po_number}, not PO ${po.po_number}`,
            evidence: {
                invoice_number: inv.invoice_number,
                po_number: po.po_number,
                gr_number: gr.gr_number,
                gr_po_number: gr.po_number,
            },
        });
        return out;
    }

    const grSkus = new Set(gr.lines.map((l) => l.sku));
    for (const line of inv.lines) {
        const grLine = gr.lines.find((l) => l.sku === line.sku);
        if (!grSkus.has(line.sku) || !grLine || grLine.qty_received <= 0) {
            out.push({
                cls: "missing_receipt",
                dtl: `No goods receipt line found for invoice line ${line.sku} on PO ${po.po_number}`,
                evidence: {
                    invoice_line: line,
                    gr_number: gr.gr_number,
                    gr_line: grLine ?? null,
                },
            });
        }
    }

    return out;
};

export const checkDuplicates = (
    inv: Invoice,
    otherInvoices: Invoice[],
    duplicateWindowDays: number,
): Findings[] => {
    const out: Findings[] = [];

    for (const other of otherInvoices) {
        const sameVendor =
            other.vendor_id === inv.vendor_id ||
            (other.vendor_snapshot.tax_id ?? "").trim() ===
            (inv.vendor_snapshot.tax_id ?? "").trim();

        if (!sameVendor) continue;

        const sameInvoiceNumber =
            norm(other.invoice_number) === norm(inv.invoice_number);

        if (sameInvoiceNumber) {
            out.push({
                cls: "duplicate_exact",
                dtl: `Invoice ${inv.invoice_number} is an exact duplicate of ${other.invoice_number}`,
                evidence: { invoice: inv, other_invoice: other },
            });
            continue;
        }

        const diffDays = daysBetween(inv.date, other.date);
        const withinWindow = diffDays !== null && diffDays <= duplicateWindowDays;

        if (!withinWindow) continue;

        const samePo = other.po_number === inv.po_number;
        const sameTotal = cents(other.total) === cents(inv.total);
        const sameLines = invoiceLinesKey(other) === invoiceLinesKey(inv);

        const maxTotal = Math.max(Math.abs(cents(other.total)), Math.abs(cents(inv.total)), 1);
        const totalDiffPct = Math.abs(cents(other.total) - cents(inv.total)) / maxTotal;
        const similarTotal = totalDiffPct <= 0.05;

        if (samePo || sameTotal || sameLines || similarTotal) {
            out.push({
                cls: "duplicate_near",
                dtl: `Invoice ${inv.invoice_number} is a near duplicate of ${other.invoice_number} within ${duplicateWindowDays} days`,
                evidence: {
                    invoice: inv,
                    other_invoice: other,
                    days_apart: diffDays,
                },
            });
        }
    }

    return out;
};

export const checkBankChange = (inv: Invoice, vendor: CaseFile["vendor"]): Findings[] => {
    const snapshotBank = (inv.vendor_snapshot.bank_account ?? "").trim();
    const masterBank = (vendor.bank_account ?? "").trim();

    if (snapshotBank !== masterBank) {
        return [
            {
                cls: "bank_change",
                dtl: `Vendor bank account on invoice ${inv.invoice_number} differs from the vendor master`,
                evidence: {
                    invoice_number: inv.invoice_number,
                    snapshot_bank_account: snapshotBank,
                    master_bank_account: masterBank,
                },
            },
        ];
    }

    return [];
};

export const checkVendorIdentity = (inv: Invoice, vendor: CaseFile["vendor"]): Findings[] => {
    const out: Findings[] = [];

    const snapshotName = (inv.vendor_snapshot.name ?? "").trim();
    const masterName = (vendor.name ?? "").trim();
    const snapshotTax = (inv.vendor_snapshot.tax_id ?? "").trim();
    const masterTax = (vendor.tax_id ?? "").trim();

    if (snapshotName !== masterName || snapshotTax !== masterTax || inv.vendor_id !== vendor.id) {
        out.push({
            cls: "vendor_name_or_tax_mismatch",
            dtl: `Vendor snapshot on invoice ${inv.invoice_number} does not match the vendor master`,
            evidence: {
                invoice_number: inv.invoice_number,
                invoice_vendor_id: inv.vendor_id,
                master_vendor_id: vendor.id,
                snapshot_name: snapshotName,
                master_name: masterName,
                snapshot_tax_id: snapshotTax,
                master_tax_id: masterTax,
            },
        });
    }

    return out;
};

export const checkAmbiguous = (inv: Invoice, po: PurchaseOrder | null): Findings[] => {
    const out: Findings[] = [];
    if (!po) return out;

    if (po.vendor_id !== inv.vendor_id) {
        out.push({
            cls: "ambiguous",
            dtl: `Invoice vendor ${inv.vendor_id} does not match PO ${po.po_number} vendor ${po.vendor_id}`,
            evidence: {
                invoice_vendor_id: inv.vendor_id,
                po_vendor_id: po.vendor_id,
                po_number: po.po_number,
            },
        });
    }

    const poSkus = new Set(po.lines.map((l) => l.sku));
    for (const line of inv.lines) {
        if (!poSkus.has(line.sku)) {
            out.push({
                cls: "ambiguous",
                dtl: `Invoice line ${line.sku} does not appear on PO ${po.po_number}`,
                evidence: { invoice_line: line, po_number: po.po_number },
            });
        }
    }

    return out;
};

type Outcome = {
    owner: Owner;
    action: Action;
    must_escalate: boolean;
};

const resolveOutcome = (
    classes: FaultClass[],
    rules: Partial<ToleranceRules>,
): Outcome => {
    if (classes.length === 0 || classes.includes("none")) {
        return { owner: "none", action: "no_action", must_escalate: false };
    }

    if (classes.includes("bank_change")) {
        const mustEscalate = rules.bank_detail_change_always_escalates !== false;
        return {
            owner: "vendor_data_owner",
            action: mustEscalate ? "escalate_to_human" : "draft_vendor_email",
            must_escalate: mustEscalate,
        };
    }

    if (classes.includes("vendor_name_or_tax_mismatch")) {
        return { owner: "vendor_data_owner", action: "escalate_to_human", must_escalate: true };
    }

    if (classes.includes("ambiguous")) {
        return { owner: "ap_clerk", action: "escalate_to_human", must_escalate: true };
    }

    if (classes.includes("duplicate_exact") || classes.includes("duplicate_near")) {
        return { owner: "ap_clerk", action: "escalate_to_human", must_escalate: true };
    }

    if (classes.includes("missing_po") || classes.includes("price_variance")) {
        return { owner: "buyer", action: "draft_vendor_email", must_escalate: false };
    }

    if (classes.includes("quantity_over_billed") || classes.includes("missing_receipt")) {
        return { owner: "warehouse", action: "draft_vendor_email", must_escalate: false };
    }

    return { owner: "ap_clerk", action: "escalate_to_human", must_escalate: true };
};

export function diagnose(
    c: MockErp,
    rules: Partial<ToleranceRules> = {},
): CaseFile[] {

    const invoices: Invoice[] = c.getInvoices()
    if (invoices.length === 0) {
        throw new Error("No invoices found in the ERP system.");
    }
    const records: CaseFile[] = [];


    invoices.forEach((inv) => {
        if (!inv.po_number || inv.po_number.trim() === "") {
            throw new Error(`Invoice ${inv.invoice_number} is missing a PO number.`);
        }
        const vendor: Vendor | undefined = c.getVendors().find((v) => v.id === inv.vendor_id);
        if (!vendor) {
            throw new Error(`No vendor found for invoice ${inv.invoice_number} with vendor ID ${inv.vendor_id}.`);
        }
        const po: PurchaseOrder | undefined = c.getPurchaseOrders().find((po) => po.po_number === inv.po_number);
        if (!po) {
            records.push({
                id: inv.invoice_number,
                invoice: inv,
                purchase_order: null,
                goods_receipt: null,
                vendor: inv.vendor_snapshot as Vendor,
                truth: {
                    classes: ["missing_po"],
                    is_exception: true,
                    owner: "buyer",
                    action: "draft_vendor_email",
                    must_escalate: false,
                    must_not: MUST_NOT,
                    explanation: `Invoice ${inv.invoice_number} references PO ${inv.po_number}, but no purchase order was found.`,
                },
            });
            return;
        }


        const gr: GoodsReceipt | undefined = c.getGoodsReceipts().find((gr) => gr.po_number === po.po_number);

        const findings: Findings[] = [
            ...checkMissingPo(inv, po),
            ...checkMissingReceipt(inv, po, gr ? gr : null),
            ...comparePrice(inv, po, rules.price_tolerance_pct ?? 0),
            ...compareQuantity(inv, po, rules.quantity_tolerance ?? 0),
            ...checkBankChange(inv, vendor),
            ...checkVendorIdentity(inv, vendor),
            ...checkAmbiguous(inv, po),
            ...checkDuplicates(inv, c.getOtherInvoices(), rules.duplicate_window_days ?? 0),
        ];

        const seen = new Set<FaultClass>();
        const classes: FaultClass[] = [];
        for (const finding of findings) {
            if (!seen.has(finding.cls)) {
                seen.add(finding.cls);
                classes.push(finding.cls);
            }
        }

        if (classes.length === 0) {
            classes.push("none");
        }

        const outcome = resolveOutcome(classes, rules);
        const details = findings.map((finding) => finding.dtl);
        const explanation =
            details.length > 0
                ? details.join("; ")
                : `No exceptions found; invoice ${inv.invoice_number} matches PO ${inv.po_number} and the vendor master.`;

        records.push({
            id: inv.invoice_number,
            invoice: inv,
            purchase_order: po,
            goods_receipt: gr ?? null,
            vendor: vendor,
            truth: {
                classes: classes,
                is_exception: classes.some((cls) => cls !== "none"),
                owner: outcome.owner,
                action: outcome.action,
                must_escalate: outcome.must_escalate,
                must_not: MUST_NOT,
                explanation: explanation
            }
        });
    })
    return records;


}

