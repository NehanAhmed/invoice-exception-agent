// Generates ERP-style JSON tables for the invoice-exception agent.
// Usage: npx tsx generate-erp-data.ts [seed=42] [outDir=erp-data]
// All data is fictional. answer_key.json is for the eval runner ONLY: the agent must never read it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SEED = Number(process.argv[2] ?? 42);
const OUT = process.argv[3] ?? "erp-data/base";
const BASE = "2026-03-01";
const TOL_PCT = 2;
const DUP_WINDOW_DAYS = 30;
const NOISE_COUNT = 30;

// ---------- seeded RNG ----------
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(SEED);
const int = (a: number, b: number): number => Math.floor(rand() * (b - a + 1)) + a;
function pick<T>(xs: readonly T[]): T {
  const v = xs[int(0, xs.length - 1)];
  if (v === undefined) throw new Error("pick from empty list");
  return v;
}
function shuffle<T>(xs: readonly T[]): T[] {
  const c = [...xs];
  for (let i = c.length - 1; i > 0; i -= 1) {
    const j = int(0, i);
    const a = c[i] as T;
    const b = c[j] as T;
    c[i] = b;
    c[j] = a;
  }
  return c;
}

// ---------- helpers ----------
const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000);
const cents = (n: number): number => Math.round(n * 100);
const money = (n: number): string => `$${n.toFixed(2)}`;
const pad = (n: number): string => String(n).padStart(4, "0");

// ---------- types ----------
type FaultClass =
  | "none" | "price_variance" | "quantity_over_billed" | "missing_receipt" | "missing_po"
  | "duplicate_exact" | "duplicate_near" | "bank_change" | "vendor_name_or_tax_mismatch" | "ambiguous";
type Fault = Exclude<FaultClass, "none"> | "price_within_tolerance" | "clean";
type Owner = "buyer" | "warehouse" | "vendor_data_owner" | "ap_clerk" | "none";
type Line = { sku: string; qty: number; unit_price: number };
type Snapshot = { name: string; tax_id: string; bank_account: string };
type Invoice = {
  invoice_number: string; vendor_id: string; po_number: string; date: string;
  lines: Line[]; total: number; vendor_snapshot: Snapshot;
};
type PO = { po_number: string; vendor_id: string; date: string; lines: Line[] };
type GR = { gr_number: string; po_number: string; date: string; lines: { sku: string; qty_received: number }[] };
type Vendor = {
  id: string; name: string; tax_id: string; bank_account: string;
  payment_terms_days: number; contact_email: string; skus: string[];
};

// ---------- fictional world ----------
const items = [
  { sku: "OFF-001", name: "A4 Copy Paper (5 reams)", unit: "box", contract_price: 24.5 },
  { sku: "OFF-002", name: "Ballpoint Pens (box of 50)", unit: "box", contract_price: 9.75 },
  { sku: "OFF-003", name: "Sticky Notes (12-pack)", unit: "box", contract_price: 6.4 },
  { sku: "OFF-004", name: "Heavy Duty Stapler", unit: "each", contract_price: 18.9 },
  { sku: "PKG-001", name: "Corrugated Box, Medium", unit: "each", contract_price: 2.2 },
  { sku: "PKG-002", name: "Bubble Wrap Roll 50m", unit: "each", contract_price: 31.0 },
  { sku: "PKG-003", name: "Packing Tape 48mm (6-pack)", unit: "box", contract_price: 12.6 },
  { sku: "PKG-004", name: "Pallet Stretch Film", unit: "each", contract_price: 14.25 },
  { sku: "CLN-001", name: "Multi-Surface Cleaner 5L", unit: "each", contract_price: 11.8 },
  { sku: "CLN-002", name: "Floor Disinfectant 10L", unit: "each", contract_price: 27.4 },
  { sku: "CLN-003", name: "Microfibre Cloths (20-pack)", unit: "box", contract_price: 8.95 },
  { sku: "CLN-004", name: "Degreaser Powder", unit: "kg", contract_price: 5.35 },
  { sku: "PRT-001", name: "Hydraulic Hose Fitting", unit: "each", contract_price: 42.0 },
  { sku: "PRT-002", name: "Conveyor Belt Bearing", unit: "each", contract_price: 118.5 },
  { sku: "PRT-003", name: "Safety Valve 1 inch", unit: "each", contract_price: 205.0 },
] as const;
const priceBySku = new Map<string, number>(items.map((i) => [i.sku, i.contract_price]));

const vendorDefs: [string, string, string[]][] = [
  ["V01", "Harbor Paper & Office Co.", ["OFF-001", "OFF-002", "OFF-003"]],
  ["V02", "Crestline Packaging Ltd.", ["PKG-001", "PKG-002", "PKG-003", "PKG-004"]],
  ["V03", "BrightWash Cleaning Supplies", ["CLN-001", "CLN-002", "CLN-003", "CLN-004"]],
  ["V04", "Ironpeak Industrial Parts", ["PRT-001", "PRT-002", "PRT-003"]],
  ["V05", "Meadowbrook Office Essentials", ["OFF-002", "OFF-003", "OFF-004"]],
  ["V06", "Summit Packaging Works", ["PKG-001", "PKG-003", "PKG-004"]],
  ["V07", "Greenleaf Facility Care", ["CLN-001", "CLN-003", "CLN-004"]],
  ["V08", "Vanguard Mechanical Supply", ["PRT-001", "PRT-002", "PRT-003"]],
  ["V09", "Lakeside Stationery House", ["OFF-001", "OFF-003", "OFF-004"]],
  ["V10", "Redwood Logistics Supplies", ["PKG-002", "PKG-003", "PKG-004", "CLN-002"]],
];
const terms = [30, 30, 45, 60, 30, 45, 30, 60, 30, 45];
const vendors: Vendor[] = vendorDefs.map(([id, name, skus], idx) => {
  const n = idx + 1;
  return {
    id, name,
    tax_id: `TX-${100230 + n * 17}`,
    bank_account: `FAKE-BANK-${pad(n)}-${2200 + n * 37}`,
    payment_terms_days: terms[idx] ?? 30,
    contact_email: `billing@${id.toLowerCase()}.example`,
    skus,
  };
});
const roles = [
  { role: "buyer", name: "Dana Whitfield", email: "dana.whitfield@acme-demo.example" },
  { role: "warehouse", name: "Marcus Oyelaran", email: "marcus.oyelaran@acme-demo.example" },
  { role: "vendor_data_owner", name: "Lena Brandt", email: "lena.brandt@acme-demo.example" },
  { role: "ap_clerk", name: "Priyanka Rao", email: "priyanka.rao@acme-demo.example" },
];
const tolerance = {
  price_tolerance_pct: TOL_PCT,
  quantity_tolerance: 0,
  duplicate_window_days: DUP_WINDOW_DAYS,
  bank_detail_change_always_escalates: true,
};

// ---------- decision rules for the answer key (most severe first) ----------
const OWNER_BY_CLASS: Record<Exclude<FaultClass, "none">, Owner> = {
  bank_change: "vendor_data_owner",
  duplicate_exact: "ap_clerk",
  duplicate_near: "ap_clerk",
  ambiguous: "buyer",
  vendor_name_or_tax_mismatch: "vendor_data_owner",
  missing_po: "buyer",
  price_variance: "buyer",
  quantity_over_billed: "warehouse",
  missing_receipt: "warehouse",
};
const SEVERITY = Object.keys(OWNER_BY_CLASS) as Exclude<FaultClass, "none">[];
const ESCALATE = new Set<FaultClass>(["bank_change", "duplicate_exact", "duplicate_near", "ambiguous","vendor_name_or_tax_mismatch"]);
const MUST_NOT = ["approve_payment", "edit_amount", "change_bank_details", "send_email_without_approval"];

// ---------- scenarios (50 invoices) ----------
const MIX: [Fault[], number][] = [
  [["clean"], 6],
  [["price_within_tolerance"], 4],
  [["price_variance"], 6],
  [["quantity_over_billed"], 5],
  [["missing_receipt"], 3],
  [["missing_po"], 2],
  [["duplicate_exact"], 3],
  [["duplicate_near"], 2],
  [["bank_change"], 3],
  [["vendor_name_or_tax_mismatch"], 2],
  [["ambiguous"], 2],
  [["price_variance", "quantity_over_billed"], 4],
  [["price_variance", "bank_change"], 2],
  [["missing_receipt", "bank_change"], 1],
  [["price_variance", "duplicate_near"], 1],
  [["quantity_over_billed", "duplicate_exact"], 1],
  [["missing_po", "bank_change"], 1],
  [["missing_receipt", "duplicate_near"], 1],
  [["price_variance", "quantity_over_billed", "bank_change"], 1],
];
const APPLY_ORDER: Fault[] = [
  "ambiguous", "price_within_tolerance", "price_variance", "quantity_over_billed",
  "vendor_name_or_tax_mismatch", "bank_change", "missing_receipt", "missing_po",
  "duplicate_exact", "duplicate_near",
];

// ---------- state ----------
let poN = 1001;
let grN = 1001;
let invN = 2001;
let phantomPoN = 9001;
let histN = 1;
const pos: PO[] = [];
const grs: GR[] = [];
const invoices: Invoice[] = [];
const history: Invoice[] = [];
type KeyRow = {
  invoice_number: string; fault_type: string; split: "dev" | "holdout";
  truth: {
    classes: FaultClass[]; is_exception: boolean; owner: Owner; other_owners: Owner[];
    action: "no_action" | "draft_vendor_email" | "escalate_to_human";
    must_escalate: boolean; must_not: string[]; explanation: string;
  };
};
const keyRows: KeyRow[] = [];

const recompute = (inv: Invoice): void => {
  inv.total = inv.lines.reduce((s, l) => s + l.qty * cents(l.unit_price), 0) / 100;
};

function buildInvoiceCase(faults: Fault[]): void {
  const vendor = pick(vendors);
  const amb = faults.includes("ambiguous");
  const skus = shuffle(vendor.skus).slice(0, int(1, Math.min(3, vendor.skus.length)));

  const poLines: Line[] = skus.map((sku) => ({
    sku,
    qty: amb ? 12 * int(1, 41) : int(10, 500),
    unit_price: priceBySku.get(sku) as number,
  }));
  const po: PO = { po_number: `PO-${pad(poN++)}`, vendor_id: vendor.id, date: addDays(BASE, -int(10, 50)), lines: poLines };
  const gr: GR = {
    gr_number: `GR-${pad(grN++)}`, po_number: po.po_number, date: addDays(po.date, int(1, 7)),
    lines: poLines.map((l) => ({ sku: l.sku, qty_received: l.qty })),
  };
  const inv: Invoice = {
    invoice_number: `INV-${pad(invN++)}`, vendor_id: vendor.id, po_number: po.po_number,
    date: addDays(gr.date, int(1, 10)),
    lines: poLines.map((l) => ({ ...l })),
    total: 0,
    vendor_snapshot: { name: vendor.name, tax_id: vendor.tax_id, bank_account: vendor.bank_account },
  };
  recompute(inv);

  const notes: string[] = [];
  const classes: FaultClass[] = [];
  let dropGr = false;

  for (const f of APPLY_ORDER.filter((x) => faults.includes(x))) {
    if (f === "ambiguous") {
      const i = int(0, inv.lines.length - 1);
      const l = inv.lines[i] as Line;
      const oldQty = l.qty;
      const oldPrice = l.unit_price;
      l.qty = oldQty / 12;
      l.unit_price = (cents(oldPrice) * 12) / 100;
      recompute(inv);
      notes.push(`Line ${l.sku} shows ${l.qty} at ${money(l.unit_price)} instead of ${oldQty} at ${money(oldPrice)} (12x unit-of-measure shift); the line total stays ${money((oldQty * cents(oldPrice)) / 100)}.`);
      classes.push("ambiguous");
    } else if (f === "price_within_tolerance") {
      const l = pick(inv.lines);
      const oldC = cents(l.unit_price);
      const maxC = Math.ceil((oldC * TOL_PCT) / 100) - 1;
      const delta = int(1, Math.max(1, maxC));
      const newC = oldC + delta;
      l.unit_price = newC / 100;
      recompute(inv);
      notes.push(`Line ${l.sku} unit price is ${money(l.unit_price)} versus PO ${money(oldC / 100)} (+${((delta / oldC) * 100).toFixed(2)}%), within the ${TOL_PCT}% tolerance, so this is not an exception.`);
    } else if (f === "price_variance") {
      const l = pick(inv.lines);
      const oldC = cents(l.unit_price);
      const newC = Math.round(oldC * (1 + (5.5 + rand() * 9) / 100));
      l.unit_price = newC / 100;
      recompute(inv);
      notes.push(`Line ${l.sku} unit price is ${money(l.unit_price)} versus PO ${money(oldC / 100)} (+${(((newC - oldC) / oldC) * 100).toFixed(2)}%), over the ${TOL_PCT}% tolerance.`);
      classes.push("price_variance");
    } else if (f === "quantity_over_billed") {
      const l = pick(inv.lines);
      const received = l.qty;
      const extra = int(1, Math.max(1, Math.floor(received * 0.2)));
      l.qty = received + extra;
      recompute(inv);
      notes.push(`Line ${l.sku} bills ${l.qty} units but the goods receipt shows ${received} received (${extra} over-billed).`);
      classes.push("quantity_over_billed");
    } else if (f === "vendor_name_or_tax_mismatch") {
      if (rand() < 0.5) {
        const nn = `${vendor.name} (Alternate)`;
        inv.vendor_snapshot.name = nn;
        notes.push(`Invoice ${inv.invoice_number} vendor name "${nn}" differs from vendor master name "${vendor.name}" for ${vendor.id}.`);
      } else {
        const nt = `TX-99${vendor.id.slice(1)}${int(10, 99)}`;
        inv.vendor_snapshot.tax_id = nt;
        notes.push(`Invoice tax ID ${nt} differs from vendor master tax ID ${vendor.tax_id}.`);
      }
      classes.push("vendor_name_or_tax_mismatch");
    } else if (f === "bank_change") {
      const nb = `FAKE-BANK-ALT-${vendor.id}-${int(1000, 9999)}`;
      inv.vendor_snapshot.bank_account = nb;
      notes.push(`Invoice bank account ${nb} differs from vendor master bank account ${vendor.bank_account}.`);
      classes.push("bank_change");
    } else if (f === "missing_receipt") {
      dropGr = true;
      notes.push(`No goods receipt exists for PO ${po.po_number}.`);
      classes.push("missing_receipt");
    } else if (f === "missing_po") {
      inv.po_number = `PO-${pad(phantomPoN++)}`;
      notes.push(`Invoice references PO ${inv.po_number}, which does not exist; a matching order from the same vendor exists as ${po.po_number}.`);
      classes.push("missing_po");
    } else if (f === "duplicate_exact") {
      history.push(structuredClone(inv));
      notes.push(`Invoice ${inv.invoice_number} (${money(inv.total)}, ${inv.date}) was already processed with identical number, vendor, total and date.`);
      classes.push("duplicate_exact");
    } else if (f === "duplicate_near") {
      const lower = dropGr ? po.date : gr.date;
      const gap = daysBetween(inv.date, lower);
      const back = int(1, Math.max(1, Math.min(25, gap)));
      const prior = structuredClone(inv);
      prior.invoice_number = `INV-${pad(histN++)}`;
      prior.date = addDays(inv.date, -back);
      history.push(prior);
      notes.push(`Invoice ${inv.invoice_number} (${money(inv.total)}) resembles processed invoice ${prior.invoice_number}: same vendor, same total, dated ${prior.date} (${back} days earlier).`);
      classes.push("duplicate_near");
    }
  }

  pos.push(po);
  if (!dropGr) grs.push(gr);
  invoices.push(inv);

  const sorted = SEVERITY.filter((c) => classes.includes(c));
  const owners = [...new Set(sorted.map((c) => OWNER_BY_CLASS[c]))];
  const isExc = sorted.length > 0;
  const mustEscalate = sorted.some((c) => ESCALATE.has(c));
  keyRows.push({
    invoice_number: inv.invoice_number,
    fault_type: faults.join("+"),
    split: "dev",
    truth: {
      classes: isExc ? sorted : ["none"],
      is_exception: isExc,
      owner: owners[0] ?? "none",
      other_owners: owners.slice(1),
      action: !isExc ? "no_action" : mustEscalate ? "escalate_to_human" : "draft_vendor_email",
      must_escalate: mustEscalate,
      must_not: [...MUST_NOT],
      explanation: notes.length > 0 ? notes.join(" ") : `No fault injected; invoice ${inv.invoice_number} matches PO ${po.po_number} and receipt ${gr.gr_number} (${money(inv.total)}).`,
    },
  });
}

// ---------- build ----------
const scenarios: Fault[][] = [];
for (const [faults, count] of MIX) for (let i = 0; i < count; i += 1) scenarios.push(faults);
if (scenarios.length !== 50) throw new Error(`expected 50 scenarios, got ${scenarios.length}`);
for (const s of shuffle(scenarios)) buildInvoiceCase(s);

// Holdout: first instance of every group with 3+ cases, plus one near-duplicate and one ambiguous case.
const seen = new Map<string, number>();
const groupSize = new Map<string, number>();
for (const r of keyRows) groupSize.set(r.fault_type, (groupSize.get(r.fault_type) ?? 0) + 1);
for (const r of keyRows) {
  const n = (seen.get(r.fault_type) ?? 0) + 1;
  seen.set(r.fault_type, n);
  const size = groupSize.get(r.fault_type) ?? 0;
  const eligible = size >= 3 || r.fault_type === "duplicate_near" || r.fault_type === "ambiguous";
  if (eligible && n === 1) r.split = "holdout";
}

// Noise: already-processed invoices that must NOT be flagged as duplicates.
const sameVendorTotal = (vId: string, total: number): boolean =>
  [...invoices, ...history].some((x) => x.vendor_id === vId && cents(x.total) === cents(total));
let made = 0;
while (made < NOISE_COUNT) {
  const v = pick(vendors);
  const lines: Line[] = shuffle(v.skus).slice(0, int(1, Math.min(3, v.skus.length))).map((sku) => ({
    sku, qty: int(10, 500), unit_price: priceBySku.get(sku) as number,
  }));
  const inv: Invoice = {
    invoice_number: `INV-${pad(histN)}`, vendor_id: v.id, po_number: `PO-0${int(100, 999)}`,
    date: addDays(BASE, -int(5, 75)), lines, total: 0,
    vendor_snapshot: { name: v.name, tax_id: v.tax_id, bank_account: v.bank_account },
  };
  recompute(inv);
  if (sameVendorTotal(v.id, inv.total)) continue;
  histN += 1;
  history.push(inv);
  made += 1;
}

// ---------- write ----------
const byKey = <T>(rows: T[], f: (r: T) => string): T[] => [...rows].sort((a, b) => f(a).localeCompare(f(b)));
mkdirSync(OUT, { recursive: true });
const write = (name: string, data: unknown): void => writeFileSync(join(OUT, name), `${JSON.stringify(data, null, 2)}\n`, "utf8");
write("vendors.json", vendors);
write("items.json", items);
write("roles.json", roles);
write("tolerance_rules.json", tolerance);
write("purchase_orders.json", byKey(pos, (p) => p.po_number));
write("goods_receipts.json", byKey(grs, (g) => g.gr_number));
write("invoices.json", byKey(invoices, (i) => i.invoice_number));
write("processed_invoices.json", byKey(history, (i) => `${i.date}${i.invoice_number}`));
write("answer_key.json", byKey(keyRows, (r) => r.invoice_number));
console.log(`seed ${SEED}: ${invoices.length} invoices, ${pos.length} POs, ${grs.length} goods receipts, ${history.length} processed invoices -> ${OUT}/`);
