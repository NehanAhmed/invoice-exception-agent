import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
const HAND_CASE_FILES = ['hand-cases.json', 'hand-cases-2.json'];

type Truth = {
    classes: string[]; is_exception: boolean; owner: string; other_owners: string[];
    action: string; must_escalate: boolean; must_not: string[]; explanation: string;
};
type Answer = { invoice_number: string; fault_type: string; split: string; truth: Truth };
type Line = { sku: string; qty: number; unit_price: number };
type Snapshot = { name: string; tax_id: string; bank_account?: string };
type Invoice = {
    invoice_number: string; vendor_id: string; po_number: string; date: string;
    lines: Line[]; total: number; vendor_snapshot: Snapshot;
};
type PurchaseOrder = { po_number: string; vendor_id: string; date: string; lines: Line[] };
type ReceiptLine = { sku: string; qty_received: number };
type GoodsReceipt = { gr_number: string; po_number: string; date: string; lines: ReceiptLine[] };
type HandCases = {
    invoices: Invoice[];
    purchase_orders: PurchaseOrder[];
    goods_receipts: GoodsReceipt[];
    processed_invoices: Invoice[];
    answer_key: Answer[];
};


type Check = (value: unknown, at: string) => void;

const DATA_DIR = path.resolve(import.meta.dirname, '../erp-data');
const BASE_DIR = path.join(DATA_DIR, 'base');

function fail(at: string, expected: string): never {
    throw new Error(`${at}: expected ${expected}`);
}
const bool: Check = (v, at) => {
    if (typeof v !== 'boolean') fail(at, 'boolean');
};

const str: Check = (v, at) => {
    if (typeof v !== 'string') fail(at, 'string');
};

const num: Check = (v, at) => {
    if (!Number.isFinite(v)) fail(at, 'finite number');
};

const array = (item: Check): Check => (v, at) => {
    if (!Array.isArray(v)) fail(at, 'array');
    v.forEach((x, i) => item(x, `${at}[${i}]`));
};
const optional = (check: Check): Check => (v, at) => {
    if (v !== undefined) check(v, at);
};
const object = <T>(shape: Record<keyof T, Check>): Check => (v, at) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(at, 'object');
    for (const [key, check] of Object.entries<Check>(shape)) {
        check((v as Record<string, unknown>)[key], `${at}.${key}`);
    }
};

const line = object<Line>({ sku: str, qty: num, unit_price: num });
const invoice = object<Invoice>({
    invoice_number: str, vendor_id: str, po_number: str, date: str,
    lines: array(line), total: num,
    vendor_snapshot: object<Snapshot>({ name: str, tax_id: str, bank_account: optional(str) }),
});
const purchaseOrder = object<PurchaseOrder>({
    po_number: str, vendor_id: str, date: str, lines: array(line),
});
const goodsReceipt = object<GoodsReceipt>({
    gr_number: str, po_number: str, date: str,
    lines: array(object<ReceiptLine>({ sku: str, qty_received: num })),
});
const answer = object<Answer>({
    invoice_number: str, fault_type: str, split: str,
    truth: object<Truth>({
        classes: array(str), is_exception: bool, owner: str, other_owners: array(str),
        action: str, must_escalate: bool, must_not: array(str), explanation: str,
    }),
});
const handCasesCheck = object<HandCases>({
    invoices: array(invoice),
    answer_key: array(answer),
    purchase_orders: array(purchaseOrder),
    goods_receipts: array(goodsReceipt),
    processed_invoices: array(invoice),
});

async function readJson<T>(file: string, check: Check): Promise<T> {
    try {
        const data: unknown = JSON.parse(await readFile(file, 'utf8'));
        check(data, '$');
        return data as T;
    } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`Failed to load ${file}: ${reason}`, { cause });
    }
}

async function writeJson(file: string, data: unknown): Promise<void> {
    const tmp = `${file}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, file);
}

function assertUnique<T>(rows: T[], getId: (row: T) => string, label: string): void {
    const seen = new Set<string>();
    for (const row of rows) {
        const id = getId(row);
        if (seen.has(id)) throw new Error(`Duplicate ${label}: ${id}`);
        seen.add(id);
    }
}

async function buildErpData(): Promise<void> {
    const [invoices, purchaseOrders, goodsReceipts, processed, answers, handCases] = await Promise.all([
        readJson<Invoice[]>(path.join(BASE_DIR, 'invoices.json'), array(invoice)),
        readJson<PurchaseOrder[]>(path.join(BASE_DIR, 'purchase_orders.json'), array(purchaseOrder)),
        readJson<GoodsReceipt[]>(path.join(BASE_DIR, 'goods_receipts.json'), array(goodsReceipt)),
        readJson<Invoice[]>(path.join(BASE_DIR, 'processed_invoices.json'), array(invoice)),
        readJson<Answer[]>(path.join(BASE_DIR, 'answer_key.json'), array(answer)),
        Promise.all(HAND_CASE_FILES.map((file) =>
            readJson<HandCases>(path.join(DATA_DIR, file), handCasesCheck))),
    ]);

    const mergedInvoices = [...invoices, ...handCases.flatMap((h) => h.invoices)];
    const mergedPOs = [...purchaseOrders, ...handCases.flatMap((h) => h.purchase_orders)];
    const mergedGRs = [...goodsReceipts, ...handCases.flatMap((h) => h.goods_receipts)];
    const mergedProcessed = [...processed, ...handCases.flatMap((h) => h.processed_invoices)];
    const mergedAnswers = [...answers, ...handCases.flatMap((h) => h.answer_key)];

    assertUnique(mergedInvoices, (i) => i.invoice_number, 'invoice_number');
    assertUnique(mergedPOs, (po) => po.po_number, 'po_number');
    assertUnique(mergedGRs, (gr) => gr.gr_number, 'gr_number');
    assertUnique(mergedAnswers, (a) => a.invoice_number, 'answer_key invoice_number');

    await Promise.all([
        writeJson(path.join(DATA_DIR, 'invoices.json'), mergedInvoices),
        writeJson(path.join(DATA_DIR, 'purchase_orders.json'), mergedPOs),
        writeJson(path.join(DATA_DIR, 'goods_receipts.json'), mergedGRs),
        writeJson(path.join(DATA_DIR, 'processed_invoices.json'), mergedProcessed),
        writeJson(path.join(DATA_DIR, 'answer_key.json'), mergedAnswers),
    ]);
}

await buildErpData();