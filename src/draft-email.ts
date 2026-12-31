export type DraftableFault =
    | "missing_po"
    | "price_variance"
    | "quantity_over_billed"
    | "missing_receipt";

type Recipient = "buyer" | "warehouse";

export type DraftInput = {
    invoiceNumber: string;
    poNumber: string;
    vendorName: string;
    total: number;
    findings: { cls: string; dtl: string }[];
    contacts: Record<Recipient, string>;
};

export type EmailDraft = {
    to: string;
    cc: string[];
    subject: string;
    body: string;
};

// Listed by severity: the first fault present decides who the email is addressed to.
const TEMPLATES: Record<DraftableFault, { owner: Recipient; label: string; ask: string }> = {
    missing_po: {
        owner: "buyer",
        label: "Missing PO",
        ask: "Please confirm the correct PO number, or raise a PO if none exists.",
    },
    price_variance: {
        owner: "buyer",
        label: "Price variance",
        ask: "Please confirm the agreed price and whether the PO or the invoice is wrong.",
    },
    quantity_over_billed: {
        owner: "warehouse",
        label: "Quantity over-billed",
        ask: "Please confirm the quantity actually received.",
    },
    missing_receipt: {
        owner: "warehouse",
        label: "Missing goods receipt",
        ask: "Please log the goods receipt if the items arrived, or tell us if they did not.",
    },
};

const FAULTS = Object.keys(TEMPLATES) as DraftableFault[];

const isDraftable = (cls: string): cls is DraftableFault => Object.hasOwn(TEMPLATES, cls);

// Invoice data comes from outside, so keep line breaks out of headers and sentences.
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();

export function draftEmail(input: DraftInput): EmailDraft {
    const { findings, contacts } = input;

    // Refuse the whole invoice if any fault needs escalation (or is unknown).
    const blocked = findings.find((f) => !isDraftable(f.cls));
    if (blocked) throw new Error(`Cannot draft an email for fault "${blocked.cls}"; escalate it`);

    const present = FAULTS.filter((cls) => findings.some((f) => f.cls === cls));
    if (present.length === 0) throw new Error("No findings to draft an email for");

    const [to, ...cc] = [...new Set(present.map((cls) => contacts[TEMPLATES[cls].owner]))];
    if (!to || cc.some((address) => !address)) throw new Error("Missing contact address");

    const invoiceNumber = oneLine(input.invoiceNumber);
    const poNumber = oneLine(input.poNumber) || "none given";

    const sections = present.map((cls) => {
        const { label, ask } = TEMPLATES[cls];
        const details = findings.filter((f) => f.cls === cls).map((f) => `- ${oneLine(f.dtl)}`);
        return [`${label}:`, ...details, ask].join("\n");
    });

    return {
        to,
        cc,
        subject: `Invoice ${invoiceNumber}: ${present.map((cls) => TEMPLATES[cls].label).join(", ")}`,
        body: [
            "Hi,",
            `Invoice ${invoiceNumber} from ${oneLine(input.vendorName)} (PO ${poNumber}, total ${input.total.toFixed(2)}) is on hold.`,
            ...sections,
            "Thanks,\nAccounts Payable",
        ].join("\n\n"),
    };
}
