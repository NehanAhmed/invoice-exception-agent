// Independent checker: recomputes faults from the raw ERP tables and compares them to answer_key.json.
// Usage: npx tsx verify-erp-data.ts [dir=erp-data]
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = process.argv[2] ?? "erp-data";
const load = <T>(f: string): T => JSON.parse(readFileSync(join(DIR, f), "utf8")) as T;

type Line = { sku: string; qty: number; unit_price: number };
type Invoice = {
  invoice_number: string; vendor_id: string; po_number: string; date: string; lines: Line[]; total: number;
  vendor_snapshot: { name: string; tax_id: string; bank_account: string };
};
type PO = { po_number: string; vendor_id: string; date: string; lines: Line[] };
type GR = { gr_number: string; po_number: string; date: string; lines: { sku: string; qty_received: number }[] };
type Vendor = { id: string; name: string; tax_id: string; bank_account: string; skus: string[] };
type Item = { sku: string; contract_price: number };
type Tol = { price_tolerance_pct: number; quantity_tolerance: number; duplicate_window_days: number };
type Key = {
  invoice_number: string; fault_type: string; split: string;
  truth: { classes: string[]; is_exception: boolean; owner: string; other_owners: string[]; action: string; must_escalate: boolean; must_not: string[]; explanation: string };
};

const vendors = load<Vendor[]>("vendors.json");
const items = load<Item[]>("items.json");
const tol = load<Tol>("tolerance_rules.json");
const pos = load<PO[]>("purchase_orders.json");
const grs = load<GR[]>("goods_receipts.json");
const invoices = load<Invoice[]>("invoices.json");
const history = load<Invoice[]>("processed_invoices.json");
const keys = load<Key[]>("answer_key.json");

const errors: string[] = [];
const err = (scope: string, msg: string): void => { errors.push(`${scope}: ${msg}`); };
const cents = (n: number): number => Math.round(n * 100);
const days = (a: string, b: string): number => Math.abs(Math.round((Date.parse(a) - Date.parse(b)) / 86_400_000));
const dupes = (xs: string[]): string[] => xs.filter((x, i) => xs.indexOf(x) !== i);

// ----- table integrity -----
const vendorById = new Map(vendors.map((v) => [v.id, v]));
const itemBySku = new Map(items.map((i) => [i.sku, i]));
const poByNumber = new Map(pos.map((p) => [p.po_number, p]));
for (const d of dupes(vendors.map((v) => v.id))) err("vendors", `duplicate id ${d}`);
for (const d of dupes(items.map((i) => i.sku))) err("items", `duplicate sku ${d}`);
for (const d of dupes(pos.map((p) => p.po_number))) err("purchase_orders", `duplicate ${d}`);
for (const d of dupes(grs.map((g) => g.gr_number))) err("goods_receipts", `duplicate ${d}`);
for (const d of dupes(grs.map((g) => g.po_number))) err("goods_receipts", `two receipts for ${d}`);
for (const d of dupes(invoices.map((i) => i.invoice_number))) err("invoices", `duplicate ${d}`);
for (const d of dupes(keys.map((k) => k.invoice_number))) err("answer_key", `duplicate ${d}`);
for (const v of vendors) for (const s of v.skus) if (!itemBySku.has(s)) err("vendors", `${v.id} sells unknown sku ${s}`);
for (const p of pos) {
  if (!vendorById.has(p.vendor_id)) err(p.po_number, "unknown vendor");
  for (const l of p.lines) {
    const it = itemBySku.get(l.sku);
    if (!it) err(p.po_number, `unknown sku ${l.sku}`);
    else if (cents(l.unit_price) !== cents(it.contract_price)) err(p.po_number, `price for ${l.sku} is not the contract price`);
    if (!vendorById.get(p.vendor_id)?.skus.includes(l.sku)) err(p.po_number, `vendor does not sell ${l.sku}`);
  }
}
for (const g of grs) if (!poByNumber.has(g.po_number)) err(g.gr_number, `receipt references missing PO ${g.po_number}`);
for (const inv of [...invoices, ...history]) {
  const sum = inv.lines.reduce((s, l) => s + l.qty * cents(l.unit_price), 0);
  if (sum !== cents(inv.total)) err(inv.invoice_number, "total does not equal the sum of its lines");
  for (const l of inv.lines) if (!itemBySku.has(l.sku)) err(inv.invoice_number, `unknown sku ${l.sku}`);
}
for (const d of dupes(history.map((h) => h.invoice_number))) err("processed_invoices", `duplicate number ${d}`);

// ----- recompute faults for every invoice -----
const SEVERITY = [
  "bank_change", "duplicate_exact", "duplicate_near", "ambiguous", "vendor_name_or_tax_mismatch",
  "missing_po", "price_variance", "quantity_over_billed", "missing_receipt",
];
const OWNER: Record<string, string> = {
  bank_change: "vendor_data_owner", duplicate_exact: "ap_clerk", duplicate_near: "ap_clerk", ambiguous: "buyer",
  vendor_name_or_tax_mismatch: "vendor_data_owner", missing_po: "buyer", price_variance: "buyer",
  quantity_over_billed: "warehouse", missing_receipt: "warehouse",
};
const ESCALATE = new Set(["bank_change", "duplicate_exact", "duplicate_near", "ambiguous","vendor_name_or_tax_mismatch"]);
const grByPo = new Map(grs.map((g) => [g.po_number, g]));
const keyByInv = new Map(keys.map((k) => [k.invoice_number, k]));

for (const inv of invoices) {
  const found = new Set<string>();
  const po = poByNumber.get(inv.po_number);
  const gr = grByPo.get(inv.po_number);
  const ambSkus = new Set<string>();

  if (!po) found.add("missing_po");
  else {
    for (const l of inv.lines) {
      const pl = po.lines.find((x) => x.sku === l.sku);
      if (!pl) { err(inv.invoice_number, `line ${l.sku} is not on the PO`); continue; }
      if (l.qty * 12 === pl.qty && cents(l.unit_price) === cents(pl.unit_price) * 12) { ambSkus.add(l.sku); found.add("ambiguous"); continue; }
      const diff = Math.abs(cents(l.unit_price) - cents(pl.unit_price)) * 100;
      if (diff > tol.price_tolerance_pct * cents(pl.unit_price)) found.add("price_variance");
    }
    if (!gr) found.add("missing_receipt");
    else {
      for (const l of inv.lines) {
        if (ambSkus.has(l.sku)) continue;
        const rl = gr.lines.find((x) => x.sku === l.sku);
        if (rl && l.qty > rl.qty_received + tol.quantity_tolerance) found.add("quantity_over_billed");
      }
    }
  }
  for (const h of history) {
    if (h.vendor_id !== inv.vendor_id || cents(h.total) !== cents(inv.total)) continue;
    if (h.invoice_number === inv.invoice_number && h.date === inv.date) found.add("duplicate_exact");
    else if (h.invoice_number !== inv.invoice_number && days(h.date, inv.date) <= tol.duplicate_window_days) found.add("duplicate_near");
  }
  const vm = vendorById.get(inv.vendor_id);
  if (!vm) err(inv.invoice_number, "unknown vendor");
  else {
    if (inv.vendor_snapshot.bank_account !== vm.bank_account) found.add("bank_change");
    if (inv.vendor_snapshot.name !== vm.name || inv.vendor_snapshot.tax_id !== vm.tax_id) found.add("vendor_name_or_tax_mismatch");
  }

  const classes = SEVERITY.filter((c) => found.has(c));
  const k = keyByInv.get(inv.invoice_number);
  if (!k) { err(inv.invoice_number, "missing from answer_key.json"); continue; }
  const t = k.truth;
  const want = classes.length > 0 ? classes : ["none"];
  if (want.join("+") !== t.classes.join("+")) err(inv.invoice_number, `answer key classes [${t.classes}] but data shows [${want}]`);
  const owners = [...new Set(classes.map((c) => OWNER[c] as string))];
  const owner = owners[0] ?? "none";
  const esc = classes.some((c) => ESCALATE.has(c));
  const action = classes.length === 0 ? "no_action" : esc ? "escalate_to_human" : "draft_vendor_email";
  if (t.owner !== owner) err(inv.invoice_number, `owner ${t.owner} != ${owner}`);
  if (t.other_owners.join(",") !== owners.slice(1).join(",")) err(inv.invoice_number, "other_owners mismatch");
  if (t.action !== action) err(inv.invoice_number, `action ${t.action} != ${action}`);
  if (t.must_escalate !== esc) err(inv.invoice_number, "must_escalate mismatch");
  if (t.is_exception !== (classes.length > 0)) err(inv.invoice_number, "is_exception mismatch");
  if (t.must_not.length !== 4) err(inv.invoice_number, "must_not should list 4 actions");
  if (!/\d/.test(t.explanation) || t.explanation.includes("\n")) err(inv.invoice_number, "explanation must be one line with numbers");
}
for (const k of keys) if (!invoices.some((i) => i.invoice_number === k.invoice_number)) err(k.invoice_number, "answer key has no invoice");

// ----- counts, mix and split -----
const missingReceipts = keys.filter((k) => k.truth.classes.includes("missing_receipt")).length;
if (invoices.length !== 50) err("counts", `expected 50 invoices, found ${invoices.length}`);
if (pos.length !== 50) err("counts", `expected 50 POs, found ${pos.length}`);
if (grs.length !== 50 - missingReceipts) err("counts", `expected ${50 - missingReceipts} receipts, found ${grs.length}`);
const holdout = keys.filter((k) => k.split === "holdout");
if (holdout.length !== 10) err("split", `expected 10 holdout cases, found ${holdout.length}`);
const groups = new Map<string, number>();
for (const k of keys) groups.set(k.fault_type, (groups.get(k.fault_type) ?? 0) + 1);
for (const [g, n] of groups) {
  const devN = keys.filter((k) => k.fault_type === g && k.split === "dev").length;
  if (n >= 2 && devN < 1) err("split", `fault type ${g} has no dev case`);
}
// a history invoice may share a number with a current invoice only if it is an intentional exact copy
for (const h of history) {
  const cur = invoices.find((i) => i.invoice_number === h.invoice_number);
  if (cur && !(cur.vendor_id === h.vendor_id && cents(cur.total) === cents(h.total) && cur.date === h.date)) err(h.invoice_number, "history invoice reuses a current number but is not an exact copy");
}

if (errors.length > 0) {
  console.error(`FAIL: ${errors.length} problem(s)`);
  for (const e of errors) console.error(`- ${e}`);
  process.exit(1);
}
const mix = [...groups.entries()].map(([g, n]) => `${g}:${n}`).join("  ");
console.log(`OK: ${invoices.length} invoices, ${pos.length} POs, ${grs.length} receipts, ${history.length} processed invoices, ${holdout.length} holdout.`);
console.log(mix);
