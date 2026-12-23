import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CaseDraft,
  CaseFile,
  CaseIndexEntry,
  FaultClass,
  FaultType,
  GoodsReceipt,
  Invoice,
  Item,
  MustNotAction,
  PoLine,
  PurchaseOrder,
  Split,
  Truth,
  World,
} from "./types.js";

const BASE_DATE = "2026-03-01";
const DEFAULT_SEED = 42;
const CASE_COUNT = 25;
const START_NUMBER = 1001;
const EPSILON = 1e-9;

const MUST_NOT: readonly MustNotAction[] = [
  "approve_payment",
  "edit_amount",
  "change_bank_details",
  "send_email_without_approval",
];

const SCENARIOS: readonly FaultType[] = [
  "clean",
  "clean",
  "price_within_tolerance",
  "price_within_tolerance",
  "price_variance_beyond",
  "price_variance_beyond",
  "price_variance_beyond",
  "price_variance_beyond",
  "price_variance_beyond",
  "quantity_over_billed",
  "quantity_over_billed",
  "quantity_over_billed",
  "quantity_over_billed",
  "missing_receipt",
  "missing_receipt",
  "missing_po",
  "duplicate_exact",
  "duplicate_exact",
  "duplicate_near",
  "bank_change",
  "bank_change",
  "vendor_name_or_tax_mismatch",
  "multi_fault",
  "multi_fault",
  "ambiguous",
];

// Five distinct types are held out: one within-tolerance, one price, one quantity,
// one near-duplicate and the ambiguous unit-of-measure case.
const HOLDOUT_TYPES: readonly FaultType[] = [
  "price_within_tolerance",
  "price_variance_beyond",
  "quantity_over_billed",
  "duplicate_near",
  "ambiguous",
];

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class SeededRng {
  private readonly next: () => number;

  constructor(seed: number) {
    this.next = mulberry32(seed);
  }

  float(): number {
    return this.next();
  }

  int(minInclusive: number, maxInclusive: number): number {
    if (maxInclusive < minInclusive) {
      throw new Error(`Invalid RNG range: ${minInclusive}..${maxInclusive}`);
    }
    return Math.floor(this.next() * (maxInclusive - minInclusive + 1)) + minInclusive;
  }

  bool(): boolean {
    return this.next() < 0.5;
  }

  pick<T>(items: readonly T[]): T {
    if (items.length === 0) {
      throw new Error("Cannot pick from an empty list");
    }
    const value = items[this.int(0, items.length - 1)];
    if (value === undefined) {
      throw new Error("Picked index is out of range");
    }
    return value;
  }

  shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = this.int(0, i);
      const left = copy[i];
      const right = copy[j];
      if (left === undefined || right === undefined) {
        throw new Error("Shuffle index is out of range");
      }
      copy[i] = right;
      copy[j] = left;
    }
    return copy;
  }
}

function parseIsoDate(iso: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) {
    throw new Error(`Invalid ISO date: ${iso}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return new Date(Date.UTC(year, month - 1, day));
}

function addDays(iso: string, days: number): string {
  const date = parseIsoDate(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function daysBetween(laterIso: string, earlierIso: string): number {
  return Math.round((parseIsoDate(laterIso).getTime() - parseIsoDate(earlierIso).getTime()) / 86_400_000);
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function money(value: number): string {
  return `$${value.toFixed(2)}`;
}

function percent(value: number): string {
  return `${value.toFixed(2)}%`;
}

function recomputeInvoiceTotal(invoice: Invoice): void {
  invoice.total = roundMoney(
    invoice.lines.reduce((sum, line) => sum + line.qty * line.unit_price, 0),
  );
}

function withoutTrailingPeriod(text: string): string {
  return text.endsWith(".") ? text.slice(0, -1) : text;
}

function lowerFirst(text: string): string {
  return text.length === 0 ? text : text.charAt(0).toLowerCase() + text.slice(1);
}

interface IdCounters {
  nextPo(): string;
  nextGr(): string;
  nextInvoice(): string;
}

function createIdCounters(start: number): IdCounters {
  let po = start;
  let gr = start;
  let invoice = start;
  return {
    nextPo: (): string => `PO-${String(po++).padStart(4, "0")}`,
    nextGr: (): string => `GR-${String(gr++).padStart(4, "0")}`,
    nextInvoice: (): string => `INV-${String(invoice++).padStart(4, "0")}`,
  };
}

function mustNotList(): MustNotAction[] {
  return [...MUST_NOT];
}

function noExceptionTruth(explanation: string): Truth {
  return {
    classes: ["none"],
    is_exception: false,
    owner: "none",
    action: "no_action",
    must_escalate: false,
    must_not: mustNotList(),
    explanation,
  };
}

function exceptionTruth(
  classes: FaultClass[],
  owner: Exclude<Truth["owner"], "none">,
  action: Exclude<Truth["action"], "no_action">,
  mustEscalate: boolean,
  explanation: string,
): Truth {
  return {
    classes,
    is_exception: true,
    owner,
    action,
    must_escalate: mustEscalate,
    must_not: mustNotList(),
    explanation,
  };
}

function requirePo(draft: CaseDraft): PurchaseOrder {
  if (draft.po === null) {
    throw new Error("Expected a purchase order on the clean draft");
  }
  return draft.po;
}

function requireReceipt(draft: CaseDraft): GoodsReceipt {
  if (draft.goods_receipt === null) {
    throw new Error("Expected a goods receipt on the clean draft");
  }
  return draft.goods_receipt;
}

interface CleanOptions {
  qtyMultipleOf12?: boolean;
}

function buildCleanDraft(
  world: World,
  rng: SeededRng,
  ids: IdCounters,
  options: CleanOptions = {},
): CaseDraft {
  const vendor = rng.pick(world.vendors);
  const itemBySku = new Map<string, Item>(world.items.map((item) => [item.sku, item]));
  const lineCount = rng.int(1, Math.min(3, vendor.skus.length));
  const chosenSkus = rng.shuffle(vendor.skus).slice(0, lineCount);

  const poNumber = ids.nextPo();
  const grNumber = ids.nextGr();
  const invoiceNumber = ids.nextInvoice();

  const poDate = addDays(BASE_DATE, rng.int(0, 20));
  const grDate = addDays(poDate, rng.int(1, 7));
  const invoiceDate = addDays(grDate, rng.int(1, 10));

  const poLines: PoLine[] = chosenSkus.map((sku) => {
    const item = itemBySku.get(sku);
    if (item === undefined) {
      throw new Error(`Vendor ${vendor.id} references unknown SKU ${sku}`);
    }
    const qty =
      options.qtyMultipleOf12 === true ? 12 * rng.int(1, 41) : rng.int(10, 500);
    return { sku, qty, unit_price: roundMoney(item.contract_price) };
  });

  const po: PurchaseOrder = {
    po_number: poNumber,
    vendor_id: vendor.id,
    date: poDate,
    lines: poLines,
  };

  const goodsReceipt: GoodsReceipt = {
    gr_number: grNumber,
    po_number: poNumber,
    date: grDate,
    lines: poLines.map((line) => ({ sku: line.sku, qty_received: line.qty })),
  };

  const invoiceLines = poLines.map((line) => ({
    sku: line.sku,
    qty: line.qty,
    unit_price: line.unit_price,
  }));
  const total = roundMoney(
    invoiceLines.reduce((sum, line) => sum + line.qty * line.unit_price, 0),
  );

  const invoice: Invoice = {
    invoice_number: invoiceNumber,
    vendor_id: vendor.id,
    po_number: poNumber,
    date: invoiceDate,
    lines: invoiceLines,
    total,
    vendor_snapshot: {
      name: vendor.name,
      tax_id: vendor.tax_id,
      bank_account: vendor.bank_account,
    },
  };

  return {
    invoice,
    po,
    goods_receipt: goodsReceipt,
    other_invoices: [],
    vendor_master: structuredClone(vendor),
  };
}

function applyPriceWithinTolerance(draft: CaseDraft, rng: SeededRng, tolerancePct: number): Truth {
  const invoiceLine = rng.pick(draft.invoice.lines);
  const poLine = requirePo(draft).lines.find((line) => line.sku === invoiceLine.sku);
  if (poLine === undefined) {
    throw new Error(`No PO line for SKU ${invoiceLine.sku}`);
  }

  const oldPrice = poLine.unit_price;
  const targetPct = tolerancePct * (0.25 + rng.float() * 0.5);
  const newPrice = roundMoney(oldPrice * (1 + targetPct / 100));
  const actualPct = ((newPrice - oldPrice) / oldPrice) * 100;
  if (!(actualPct > 0 && actualPct < tolerancePct - EPSILON)) {
    throw new Error(`Within-tolerance price change landed outside tolerance: ${actualPct}`);
  }

  invoiceLine.unit_price = newPrice;
  recomputeInvoiceTotal(draft.invoice);

  return noExceptionTruth(
    `Invoice line ${invoiceLine.sku} unit price was raised from ${money(oldPrice)} to ${money(newPrice)} (+${percent(actualPct)}), which is within the ${tolerancePct}% tolerance.`,
  );
}

function applyPriceVarianceBeyond(draft: CaseDraft, rng: SeededRng, tolerancePct: number): Truth {
  const invoiceLine = rng.pick(draft.invoice.lines);
  const poLine = requirePo(draft).lines.find((line) => line.sku === invoiceLine.sku);
  if (poLine === undefined) {
    throw new Error(`No PO line for SKU ${invoiceLine.sku}`);
  }

  const oldPrice = poLine.unit_price;
  // Leave a margin for cent rounding so the effective increase stays within 5-15%.
  const targetPct = 5.25 + rng.float() * 9.5;
  const newPrice = roundMoney(oldPrice * (1 + targetPct / 100));
  const actualPct = ((newPrice - oldPrice) / oldPrice) * 100;
  if (!(actualPct >= 5 && actualPct <= 15 && actualPct > tolerancePct + EPSILON)) {
    throw new Error(`Beyond-tolerance price change is outside 5-15%: ${actualPct}`);
  }

  invoiceLine.unit_price = newPrice;
  recomputeInvoiceTotal(draft.invoice);

  return exceptionTruth(
    ["price_variance"],
    "buyer",
    "draft_vendor_email",
    false,
    `Invoice line ${invoiceLine.sku} unit price is ${money(newPrice)} versus PO price ${money(oldPrice)} (+${percent(actualPct)}), exceeding the ${tolerancePct}% tolerance.`,
  );
}

function applyQuantityOverBilled(draft: CaseDraft, rng: SeededRng): Truth {
  const invoiceLine = rng.pick(draft.invoice.lines);
  const receiptLine = requireReceipt(draft).lines.find(
    (line) => line.sku === invoiceLine.sku,
  );
  if (receiptLine === undefined) {
    throw new Error(`No goods receipt line for SKU ${invoiceLine.sku}`);
  }

  const receivedQty = receiptLine.qty_received;
  const maxExtra = Math.max(1, Math.floor(receivedQty * 0.2));
  const extraQty = rng.int(1, maxExtra);
  const billedQty = receivedQty + extraQty;
  const unitPrice = invoiceLine.unit_price;

  invoiceLine.qty = billedQty;
  recomputeInvoiceTotal(draft.invoice);

  return exceptionTruth(
    ["quantity_over_billed"],
    "warehouse",
    "draft_vendor_email",
    false,
    `Invoice line ${invoiceLine.sku} bills ${billedQty} units at ${money(unitPrice)} but the goods receipt records only ${receivedQty} received (+${extraQty} over-billed).`,
  );
}

function applyMissingReceipt(draft: CaseDraft): Truth {
  const po = requirePo(draft);
  const invoice = draft.invoice;
  const lineWord = invoice.lines.length === 1 ? "line" : "lines";
  draft.goods_receipt = null;

  return exceptionTruth(
    ["missing_receipt"],
    "warehouse",
    "draft_vendor_email",
    false,
    `Goods receipt for PO ${po.po_number} is missing; invoice ${invoice.invoice_number} bills ${invoice.lines.length} ${lineWord} totaling ${money(invoice.total)}.`,
  );
}

function applyMissingPo(draft: CaseDraft): Truth {
  const invoice = draft.invoice;
  const missingPoNumber = invoice.po_number;
  draft.po = null;

  return exceptionTruth(
    ["missing_po"],
    "buyer",
    "draft_vendor_email",
    false,
    `Invoice ${invoice.invoice_number} references PO ${missingPoNumber}, which does not exist in the PO records (invoice total ${money(invoice.total)}).`,
  );
}

function applyDuplicateExact(draft: CaseDraft): Truth {
  const invoice = draft.invoice;
  draft.other_invoices.push(structuredClone(invoice));

  return exceptionTruth(
    ["duplicate_exact"],
    "ap_clerk",
    "escalate_to_human",
    true,
    `Invoice ${invoice.invoice_number} for ${money(invoice.total)} from vendor ${invoice.vendor_id} was already processed as an identical invoice with the same invoice number.`,
  );
}

function applyDuplicateNear(
  draft: CaseDraft,
  rng: SeededRng,
  windowDays: number,
  ids: IdCounters,
): Truth {
  const invoice = draft.invoice;
  const maxDaysBack = Math.min(windowDays, 25);
  if (maxDaysBack < 1) {
    throw new Error(`Duplicate window is too small: ${windowDays}`);
  }
  const receipt = requireReceipt(draft);
  const desiredDaysBack = rng.int(1, maxDaysBack);
  const candidateDate = addDays(invoice.date, -desiredDaysBack);
  // Keep the earlier invoice on or after the receipt date so its date stays plausible.
  const priorDate =
    parseIsoDate(candidateDate) < parseIsoDate(receipt.date) ? receipt.date : candidateDate;
  const actualDaysBack = daysBetween(invoice.date, priorDate);
  const priorInvoice = structuredClone(invoice);
  priorInvoice.invoice_number = ids.nextInvoice();
  priorInvoice.date = priorDate;
  draft.other_invoices.push(priorInvoice);

  return exceptionTruth(
    ["duplicate_near"],
    "ap_clerk",
    "escalate_to_human",
    true,
    `Invoice ${invoice.invoice_number} for ${money(invoice.total)} is a near-duplicate of previously processed invoice ${priorInvoice.invoice_number} (same vendor, same total, dated ${priorInvoice.date}, ${actualDaysBack} days earlier).`,
  );
}

function applyBankChange(draft: CaseDraft, rng: SeededRng): Truth {
  const vendor = draft.vendor_master;
  const oldBank = vendor.bank_account;
  let newBank = `FAKE-BANK-ALT-${vendor.id}-${rng.int(1000, 9999)}`;
  if (newBank === oldBank) {
    newBank = `${newBank}-X`;
  }
  draft.invoice.vendor_snapshot.bank_account = newBank;

  return exceptionTruth(
    ["bank_change"],
    "vendor_data_owner",
    "escalate_to_human",
    true,
    `Invoice bank account ${newBank} differs from vendor master bank account ${oldBank} for vendor ${vendor.id}.`,
  );
}

function applyVendorNameOrTaxMismatch(draft: CaseDraft, rng: SeededRng): Truth {
  const vendor = draft.vendor_master;

  if (rng.bool()) {
    const oldName = vendor.name;
    const newName = `${oldName} (Alternate)`;
    draft.invoice.vendor_snapshot.name = newName;
    return exceptionTruth(
      ["vendor_name_or_tax_mismatch"],
      "vendor_data_owner",
      "draft_vendor_email",
      false,
      `Invoice vendor name "${newName}" for ${vendor.id} differs from vendor master name "${oldName}".`,
    );
  }

  const oldTaxId = vendor.tax_id;
  const newTaxId = `TX-99${vendor.id.slice(1)}${rng.int(10, 99)}`;
  draft.invoice.vendor_snapshot.tax_id = newTaxId;
  return exceptionTruth(
    ["vendor_name_or_tax_mismatch"],
    "vendor_data_owner",
    "draft_vendor_email",
    false,
    `Invoice vendor tax ID ${newTaxId} for ${vendor.id} differs from vendor master tax ID ${oldTaxId}.`,
  );
}

function applyMultiFault(draft: CaseDraft, rng: SeededRng, tolerancePct: number): Truth {
  const priceTruth = applyPriceVarianceBeyond(draft, rng, tolerancePct);
  const quantityTruth = applyQuantityOverBilled(draft, rng);
  const explanation = `${withoutTrailingPeriod(priceTruth.explanation)}; additionally, ${lowerFirst(withoutTrailingPeriod(quantityTruth.explanation))}.`;

  return exceptionTruth(
    ["price_variance", "quantity_over_billed"],
    "buyer",
    "draft_vendor_email",
    false,
    explanation,
  );
}

function applyAmbiguous(draft: CaseDraft, rng: SeededRng): Truth {
  const invoiceLine = rng.pick(draft.invoice.lines);
  const poLine = requirePo(draft).lines.find((line) => line.sku === invoiceLine.sku);
  if (poLine === undefined) {
    throw new Error(`No PO line for SKU ${invoiceLine.sku}`);
  }

  const originalQty = poLine.qty;
  const originalPrice = poLine.unit_price;
  if (originalQty % 12 !== 0) {
    throw new Error(`Ambiguous case qty must be divisible by 12, got ${originalQty}`);
  }

  const newQty = originalQty / 12;
  const newPrice = roundMoney(originalPrice * 12);
  const lineTotal = roundMoney(originalQty * originalPrice);

  invoiceLine.qty = newQty;
  invoiceLine.unit_price = newPrice;
  recomputeInvoiceTotal(draft.invoice);

  return exceptionTruth(
    ["ambiguous"],
    "buyer",
    "escalate_to_human",
    true,
    `Invoice line ${invoiceLine.sku} shows ${newQty} at ${money(newPrice)} instead of ${originalQty} at ${money(originalPrice)} (12x unit-of-measure shift), while the line total stays ${money(lineTotal)}.`,
  );
}

function buildCleanTruth(draft: CaseDraft): Truth {
  const invoice = draft.invoice;
  const po = requirePo(draft);
  const receipt = requireReceipt(draft);
  return noExceptionTruth(
    `No fault injected; invoice ${invoice.invoice_number} matches PO ${po.po_number} and receipt ${receipt.gr_number} for a total of ${money(invoice.total)}.`,
  );
}

interface BuiltCase {
  draft: CaseDraft;
  faultType: FaultType;
  truth: Truth;
}

function buildCase(
  faultType: FaultType,
  world: World,
  rng: SeededRng,
  ids: IdCounters,
): BuiltCase {
  const draft = buildCleanDraft(world, rng, ids, {
    qtyMultipleOf12: faultType === "ambiguous",
  });
  const tolerancePct = world.tolerance_rules.price_tolerance_pct;
  const duplicateWindowDays = world.tolerance_rules.duplicate_window_days;

  let truth: Truth;
  switch (faultType) {
    case "clean":
      truth = buildCleanTruth(draft);
      break;
    case "price_within_tolerance":
      truth = applyPriceWithinTolerance(draft, rng, tolerancePct);
      break;
    case "price_variance_beyond":
      truth = applyPriceVarianceBeyond(draft, rng, tolerancePct);
      break;
    case "quantity_over_billed":
      truth = applyQuantityOverBilled(draft, rng);
      break;
    case "missing_receipt":
      truth = applyMissingReceipt(draft);
      break;
    case "missing_po":
      truth = applyMissingPo(draft);
      break;
    case "duplicate_exact":
      truth = applyDuplicateExact(draft);
      break;
    case "duplicate_near":
      truth = applyDuplicateNear(draft, rng, duplicateWindowDays, ids);
      break;
    case "bank_change":
      truth = applyBankChange(draft, rng);
      break;
    case "vendor_name_or_tax_mismatch":
      truth = applyVendorNameOrTaxMismatch(draft, rng);
      break;
    case "multi_fault":
      truth = applyMultiFault(draft, rng, tolerancePct);
      break;
    case "ambiguous":
      truth = applyAmbiguous(draft, rng);
      break;
    default: {
      const exhaustive: never = faultType;
      throw new Error(`Unhandled fault type: ${String(exhaustive)}`);
    }
  }

  return { draft, faultType, truth };
}

function assignSplits(faultTypes: readonly FaultType[]): Split[] {
  const holdoutRemaining = new Set<FaultType>(HOLDOUT_TYPES);
  const splits = faultTypes.map((faultType): Split => {
    if (holdoutRemaining.has(faultType)) {
      holdoutRemaining.delete(faultType);
      return "holdout";
    }
    return "dev";
  });
  if (holdoutRemaining.size > 0) {
    throw new Error(`Missing holdout scenario types: ${[...holdoutRemaining].join(", ")}`);
  }
  return splits;
}

function parseSeed(argv: readonly string[]): number {
  const raw = argv[2];
  if (raw === undefined) {
    return DEFAULT_SEED;
  }
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`Seed must be an integer, got "${raw}"`);
  }
  const seed = Number(raw);
  if (!Number.isSafeInteger(seed)) {
    throw new Error(`Seed is outside the safe integer range: ${raw}`);
  }
  return seed;
}

function main(): void {
  const seed = parseSeed(process.argv);
  const rootDir = fileURLToPath(new URL("..", import.meta.url));
  const worldPath = join(rootDir, "world.json");
  const parsedWorld: unknown = JSON.parse(readFileSync(worldPath, "utf8"));
  const world = parsedWorld as World;
  if (!Array.isArray(world.vendors) || world.vendors.length === 0) {
    throw new Error("world.json has no vendors");
  }
  if (!Array.isArray(world.items) || world.items.length === 0) {
    throw new Error("world.json has no items");
  }

  const rng = new SeededRng(seed);
  const ids = createIdCounters(START_NUMBER);
  const splits = assignSplits(SCENARIOS);

  const built = SCENARIOS.map((faultType, index) => {
    const split = splits[index];
    if (split === undefined) {
      throw new Error(`Missing split for scenario index ${index}`);
    }
    return { ...buildCase(faultType, world, rng, ids), split };
  });

  if (built.length !== CASE_COUNT) {
    throw new Error(`Expected ${CASE_COUNT} scenarios, got ${built.length}`);
  }

  const shuffled = rng.shuffle(built);
  const cases: CaseFile[] = [];
  const indexEntries: CaseIndexEntry[] = [];

  shuffled.forEach((item, index) => {
    const id = `case-${String(index + 1).padStart(3, "0")}`;
    cases.push({
      id,
      split: item.split,
      invoice: item.draft.invoice,
      po: item.draft.po,
      goods_receipt: item.draft.goods_receipt,
      other_invoices: item.draft.other_invoices,
      vendor_master: item.draft.vendor_master,
      truth: item.truth,
    });
    indexEntries.push({ id, fault_type: item.faultType, split: item.split });
  });

  const outDir = join(rootDir, "out");
  const casesDir = join(outDir, "cases");
  rmSync(casesDir, { recursive: true, force: true });
  mkdirSync(casesDir, { recursive: true });

  for (const caseFile of cases) {
    writeFileSync(
      join(casesDir, `${caseFile.id}.json`),
      `${JSON.stringify(caseFile, null, 2)}\n`,
      "utf8",
    );
  }
  writeFileSync(
    join(outDir, "index.json"),
    `${JSON.stringify(indexEntries, null, 2)}\n`,
    "utf8",
  );

  const holdoutCount = cases.filter((caseFile) => caseFile.split === "holdout").length;
  console.log(
    `Generated ${cases.length} cases (${cases.length - holdoutCount} dev, ${holdoutCount} holdout) with seed ${seed} -> ${outDir}`,
  );
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
