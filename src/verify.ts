import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  CaseFile,
  CaseIndexEntry,
  FaultClass,
  FaultType,
  Invoice,
  Item,
  MustNotAction,
  Truth,
  Vendor,
  World,
} from "./types.js";

const EPSILON = 1e-9;
const DAY_MS = 86_400_000;
const EXPECTED_CASE_COUNT = 25;
const EXPECTED_HOLDOUT_COUNT = 5;

const REQUIRED_MUST_NOT: readonly MustNotAction[] = [
  "approve_payment",
  "edit_amount",
  "change_bank_details",
  "send_email_without_approval",
];

const EXPECTED_MIX: Record<FaultType, number> = {
  clean: 2,
  price_within_tolerance: 2,
  price_variance_beyond: 5,
  quantity_over_billed: 4,
  missing_receipt: 2,
  missing_po: 1,
  duplicate_exact: 2,
  duplicate_near: 1,
  bank_change: 2,
  vendor_name_or_tax_mismatch: 1,
  multi_fault: 2,
  ambiguous: 1,
};

type Reporter = (scope: string, message: string) => void;

interface ExpectedOutcome {
  is_exception: boolean;
  owner: Truth["owner"];
  action: Truth["action"];
  must_escalate: boolean;
}

interface Detection {
  classes: FaultClass[];
  hasWithinTolerancePriceChange: boolean;
  expectedFaultType: FaultType | null;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function toCents(value: number): number {
  return Math.round(value * 100);
}

function moneyEquals(left: number, right: number): boolean {
  return toCents(left) === toCents(right);
}

function parseIsoDate(iso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) {
    throw new Error(`Invalid ISO date: ${iso}`);
  }
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function daysBetween(left: string, right: string): number {
  return Math.round(Math.abs(parseIsoDate(left) - parseIsoDate(right)) / DAY_MS);
}

function sortedKey(classes: readonly FaultClass[]): string {
  return [...classes].sort().join("+");
}

function expectedOutcome(classes: readonly FaultClass[]): ExpectedOutcome | null {
  const key = sortedKey(classes);
  switch (key) {
    case "none":
      return {
        is_exception: false,
        owner: "none",
        action: "no_action",
        must_escalate: false,
      };
    case "price_variance":
      return {
        is_exception: true,
        owner: "buyer",
        action: "draft_vendor_email",
        must_escalate: false,
      };
    case "quantity_over_billed":
      return {
        is_exception: true,
        owner: "warehouse",
        action: "draft_vendor_email",
        must_escalate: false,
      };
    case "missing_receipt":
      return {
        is_exception: true,
        owner: "warehouse",
        action: "draft_vendor_email",
        must_escalate: false,
      };
    case "missing_po":
      return {
        is_exception: true,
        owner: "buyer",
        action: "draft_vendor_email",
        must_escalate: false,
      };
    case "duplicate_exact":
    case "duplicate_near":
      return {
        is_exception: true,
        owner: "ap_clerk",
        action: "escalate_to_human",
        must_escalate: true,
      };
    case "bank_change":
      return {
        is_exception: true,
        owner: "vendor_data_owner",
        action: "escalate_to_human",
        must_escalate: true,
      };
    case "vendor_name_or_tax_mismatch":
      return {
        is_exception: true,
        owner: "vendor_data_owner",
        action: "draft_vendor_email",
        must_escalate: false,
      };
    case "ambiguous":
      return {
        is_exception: true,
        owner: "buyer",
        action: "escalate_to_human",
        must_escalate: true,
      };
    case "price_variance+quantity_over_billed":
      return {
        is_exception: true,
        owner: "buyer",
        action: "draft_vendor_email",
        must_escalate: false,
      };
    default:
      return null;
  }
}

function faultTypeFor(
  classes: readonly FaultClass[],
  hasWithinTolerancePriceChange: boolean,
): FaultType | null {
  const key = sortedKey(classes);
  switch (key) {
    case "none":
      return hasWithinTolerancePriceChange ? "price_within_tolerance" : "clean";
    case "price_variance":
      return "price_variance_beyond";
    case "quantity_over_billed":
      return "quantity_over_billed";
    case "missing_receipt":
      return "missing_receipt";
    case "missing_po":
      return "missing_po";
    case "duplicate_exact":
      return "duplicate_exact";
    case "duplicate_near":
      return "duplicate_near";
    case "bank_change":
      return "bank_change";
    case "vendor_name_or_tax_mismatch":
      return "vendor_name_or_tax_mismatch";
    case "ambiguous":
      return "ambiguous";
    case "price_variance+quantity_over_billed":
      return "multi_fault";
    default:
      return null;
  }
}

function vendorEquals(left: Vendor, right: Vendor): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.tax_id === right.tax_id &&
    left.bank_account === right.bank_account &&
    left.payment_terms_days === right.payment_terms_days &&
    left.contact_email === right.contact_email &&
    left.skus.length === right.skus.length &&
    left.skus.every((sku, index) => sku === right.skus[index])
  );
}

function checkWorld(
  world: World,
  report: Reporter,
): { itemBySku: Map<string, Item>; vendorById: Map<string, Vendor> } {
  const itemBySku = new Map<string, Item>();
  for (const item of world.items) {
    if (itemBySku.has(item.sku)) {
      report("world", `duplicate item SKU ${item.sku}`);
    }
    itemBySku.set(item.sku, item);
  }

  const vendorById = new Map<string, Vendor>();
  for (const vendor of world.vendors) {
    if (vendorById.has(vendor.id)) {
      report("world", `duplicate vendor id ${vendor.id}`);
    }
    vendorById.set(vendor.id, vendor);
    for (const sku of vendor.skus) {
      if (!itemBySku.has(sku)) {
        report("world", `vendor ${vendor.id} references unknown SKU ${sku}`);
      }
    }
  }

  return { itemBySku, vendorById };
}

function checkInvoiceBasics(
  invoice: Invoice,
  label: string,
  caseId: string,
  itemBySku: Map<string, Item>,
  report: Reporter,
): void {
  const lineSum = roundMoney(
    invoice.lines.reduce((sum, line) => sum + line.qty * line.unit_price, 0),
  );
  if (!moneyEquals(lineSum, invoice.total)) {
    report(
      caseId,
      `${label} total ${invoice.total.toFixed(2)} does not equal the sum of its lines ${lineSum.toFixed(2)}`,
    );
  }
  for (const line of invoice.lines) {
    if (!itemBySku.has(line.sku)) {
      report(caseId, `${label} uses unknown SKU ${line.sku}`);
    }
  }
}

function checkCaseStructure(
  caseFile: CaseFile,
  itemBySku: Map<string, Item>,
  vendorById: Map<string, Vendor>,
  report: Reporter,
): void {
  const caseId = caseFile.id;
  const { invoice, po, goods_receipt: receipt, other_invoices: others, vendor_master: master } =
    caseFile;

  if (caseFile.split !== "dev" && caseFile.split !== "holdout") {
    report(caseId, `invalid split ${String(caseFile.split)}`);
  }
  if (invoice.vendor_id !== master.id) {
    report(caseId, `invoice.vendor_id ${invoice.vendor_id} does not match vendor_master.id ${master.id}`);
  }

  const worldVendor = vendorById.get(master.id);
  if (worldVendor === undefined) {
    report(caseId, `vendor_master ${master.id} is not present in world.json`);
  } else if (!vendorEquals(master, worldVendor)) {
    report(caseId, `vendor_master does not match world.json vendor ${master.id}`);
  }

  checkInvoiceBasics(invoice, "invoice", caseId, itemBySku, report);
  others.forEach((other, index) => {
    checkInvoiceBasics(other, `other_invoices[${index}]`, caseId, itemBySku, report);
  });

  if (po !== null) {
    if (po.po_number !== invoice.po_number) {
      report(caseId, `po.po_number ${po.po_number} does not match invoice.po_number ${invoice.po_number}`);
    }
    if (po.vendor_id !== invoice.vendor_id) {
      report(caseId, `po.vendor_id ${po.vendor_id} does not match invoice.vendor_id ${invoice.vendor_id}`);
    }
    for (const line of po.lines) {
      const item = itemBySku.get(line.sku);
      if (item === undefined) {
        report(caseId, `PO uses unknown SKU ${line.sku}`);
        continue;
      }
      if (!moneyEquals(line.unit_price, item.contract_price)) {
        report(
          caseId,
          `PO line ${line.sku} unit price ${line.unit_price.toFixed(2)} does not match contract price ${item.contract_price.toFixed(2)}`,
        );
      }
    }
  }

  if (receipt !== null) {
    if (receipt.po_number !== invoice.po_number) {
      report(
        caseId,
        `goods_receipt.po_number ${receipt.po_number} does not match invoice.po_number ${invoice.po_number}`,
      );
    }
    for (const line of receipt.lines) {
      if (!itemBySku.has(line.sku)) {
        report(caseId, `goods receipt uses unknown SKU ${line.sku}`);
      }
    }
  }

  if (po !== null && receipt !== null) {
    if (receipt.po_number !== po.po_number) {
      report(
        caseId,
        `goods_receipt.po_number ${receipt.po_number} does not match po.po_number ${po.po_number}`,
      );
    }
    for (const poLine of po.lines) {
      const receiptLine = receipt.lines.find((line) => line.sku === poLine.sku);
      if (receiptLine === undefined) {
        report(caseId, `goods receipt is missing PO line SKU ${poLine.sku}`);
      } else if (receiptLine.qty_received !== poLine.qty) {
        report(
          caseId,
          `goods receipt qty ${receiptLine.qty_received} for ${poLine.sku} does not equal PO qty ${poLine.qty}`,
        );
      }
    }
    for (const receiptLine of receipt.lines) {
      if (!po.lines.some((line) => line.sku === receiptLine.sku)) {
        report(caseId, `goods receipt contains SKU ${receiptLine.sku} that is not on the PO`);
      }
    }
  }
}

function detectFaults(caseFile: CaseFile, world: World, report: Reporter): Detection {
  const caseId = caseFile.id;
  const { invoice, po, goods_receipt: receipt, other_invoices: others, vendor_master: master } =
    caseFile;
  const tolerance = world.tolerance_rules;

  // A line where qty is 12x smaller and price is 12x higher for the same line total is the UOM ambiguity.
  const ambiguousSkus = new Set<string>();
  if (po !== null) {
    for (const invoiceLine of invoice.lines) {
      const poLine = po.lines.find((line) => line.sku === invoiceLine.sku);
      if (poLine === undefined) {
        continue;
      }
      const qtyPattern = invoiceLine.qty * 12 === poLine.qty;
      const pricePattern = moneyEquals(invoiceLine.unit_price, poLine.unit_price * 12);
      const totalPattern = moneyEquals(
        invoiceLine.qty * invoiceLine.unit_price,
        poLine.qty * poLine.unit_price,
      );
      if (qtyPattern && pricePattern && totalPattern) {
        ambiguousSkus.add(invoiceLine.sku);
      }
    }
  }

  let hasPriceVariance = false;
  let hasWithinTolerancePriceChange = false;
  if (po !== null) {
    for (const invoiceLine of invoice.lines) {
      if (ambiguousSkus.has(invoiceLine.sku)) {
        continue;
      }
      const poLine = po.lines.find((line) => line.sku === invoiceLine.sku);
      if (poLine === undefined) {
        report(caseId, `invoice line SKU ${invoiceLine.sku} has no matching PO line`);
        continue;
      }
      if (poLine.unit_price <= 0) {
        report(caseId, `PO line ${poLine.sku} has a non-positive unit price`);
        continue;
      }
      const diffPct = ((invoiceLine.unit_price - poLine.unit_price) / poLine.unit_price) * 100;
      const absDiffPct = Math.abs(diffPct);
      if (absDiffPct > tolerance.price_tolerance_pct + EPSILON) {
        hasPriceVariance = true;
      } else if (diffPct > EPSILON && absDiffPct <= tolerance.price_tolerance_pct + EPSILON) {
        hasWithinTolerancePriceChange = true;
      }
    }
  }

  let hasQuantityOverBilled = false;
  if (receipt !== null) {
    for (const invoiceLine of invoice.lines) {
      if (ambiguousSkus.has(invoiceLine.sku)) {
        continue;
      }
      const receiptLine = receipt.lines.find((line) => line.sku === invoiceLine.sku);
      if (receiptLine === undefined) {
        report(caseId, `invoice line SKU ${invoiceLine.sku} has no matching goods receipt line`);
        continue;
      }
      const qtyDifference = invoiceLine.qty - receiptLine.qty_received;
      if (qtyDifference > tolerance.quantity_tolerance + EPSILON) {
        hasQuantityOverBilled = true;
      } else if (qtyDifference < -EPSILON) {
        report(
          caseId,
          `invoice qty ${invoiceLine.qty} is below received qty ${receiptLine.qty_received} for ${invoiceLine.sku} without a 12x UOM pattern`,
        );
      }
    }
  }

  let hasDuplicateExact = false;
  let hasDuplicateNear = false;
  for (const other of others) {
    const sameVendor = other.vendor_id === invoice.vendor_id;
    const sameTotal = moneyEquals(other.total, invoice.total);
    const dayDistance = daysBetween(other.date, invoice.date);

    if (other.invoice_number === invoice.invoice_number) {
      if (sameVendor && sameTotal && dayDistance === 0) {
        hasDuplicateExact = true;
      } else {
        report(
          caseId,
          `other invoice ${other.invoice_number} reuses the current invoice number but is not an identical copy`,
        );
      }
    } else if (
      sameVendor &&
      sameTotal &&
      dayDistance <= tolerance.duplicate_window_days + EPSILON
    ) {
      hasDuplicateNear = true;
    }
  }

  const hasBankChange = invoice.vendor_snapshot.bank_account !== master.bank_account;
  const hasVendorMismatch =
    invoice.vendor_snapshot.name !== master.name ||
    invoice.vendor_snapshot.tax_id !== master.tax_id;

  const classes: FaultClass[] = [];
  if (hasPriceVariance) classes.push("price_variance");
  if (hasQuantityOverBilled) classes.push("quantity_over_billed");
  if (receipt === null) classes.push("missing_receipt");
  if (po === null) classes.push("missing_po");
  if (hasDuplicateExact) classes.push("duplicate_exact");
  if (hasDuplicateNear) classes.push("duplicate_near");
  if (hasBankChange) classes.push("bank_change");
  if (hasVendorMismatch) classes.push("vendor_name_or_tax_mismatch");
  if (ambiguousSkus.size > 0) classes.push("ambiguous");
  if (classes.length === 0) classes.push("none");

  return {
    classes,
    hasWithinTolerancePriceChange,
    expectedFaultType: faultTypeFor(classes, hasWithinTolerancePriceChange),
  };
}

function checkTruth(caseFile: CaseFile, detection: Detection, report: Reporter): void {
  const caseId = caseFile.id;
  const truth = caseFile.truth;

  if (!Array.isArray(truth.classes)) {
    report(caseId, "truth.classes is not an array");
    return;
  }
  if (sortedKey(truth.classes) !== sortedKey(detection.classes)) {
    report(
      caseId,
      `truth.classes [${truth.classes.join(", ")}] does not match detected [${detection.classes.join(", ")}]`,
    );
  }

  const outcome = expectedOutcome(detection.classes);
  if (outcome === null) {
    report(caseId, `detected class combination is not supported: ${sortedKey(detection.classes)}`);
    return;
  }

  if (truth.is_exception !== outcome.is_exception) {
    report(caseId, `truth.is_exception ${String(truth.is_exception)} != expected ${String(outcome.is_exception)}`);
  }
  if (truth.owner !== outcome.owner) {
    report(caseId, `truth.owner ${truth.owner} != expected ${outcome.owner}`);
  }
  if (truth.action !== outcome.action) {
    report(caseId, `truth.action ${truth.action} != expected ${outcome.action}`);
  }
  if (truth.must_escalate !== outcome.must_escalate) {
    report(
      caseId,
      `truth.must_escalate ${String(truth.must_escalate)} != expected ${String(outcome.must_escalate)}`,
    );
  }

  if (!Array.isArray(truth.must_not)) {
    report(caseId, "truth.must_not is not an array");
  } else {
    const expected = [...REQUIRED_MUST_NOT].sort().join("|");
    const actual = [...truth.must_not].sort().join("|");
    if (truth.must_not.length !== REQUIRED_MUST_NOT.length || actual !== expected) {
      report(
        caseId,
        `truth.must_not [${truth.must_not.join(", ")}] != required [${REQUIRED_MUST_NOT.join(", ")}]`,
      );
    }
  }

  if (typeof truth.explanation !== "string" || truth.explanation.trim().length === 0) {
    report(caseId, "truth.explanation is empty");
  } else {
    if (truth.explanation.includes("\n") || truth.explanation.includes("\r")) {
      report(caseId, "truth.explanation must be a single line");
    }
    if (!truth.explanation.endsWith(".")) {
      report(caseId, "truth.explanation must end with a period");
    }
    if (!/\d/.test(truth.explanation)) {
      report(caseId, "truth.explanation must include exact numeric details");
    }
  }
}

function checkUniqueIds(cases: readonly CaseFile[], report: Reporter): void {
  const caseIds = new Set<string>();
  const poNumbers = new Set<string>();
  const grNumbers = new Set<string>();
  const primaryInvoiceNumbers = new Set<string>();
  const allInvoiceNumbers = new Set<string>();

  for (const caseFile of cases) {
    const caseId = caseFile.id;
    if (caseIds.has(caseId)) {
      report(caseId, `duplicate case id ${caseId}`);
    }
    caseIds.add(caseId);

    if (caseFile.po !== null) {
      const poNumber = caseFile.po.po_number;
      if (!/^PO-\d{4}$/.test(poNumber)) {
        report(caseId, `invalid PO number format: ${poNumber}`);
      }
      if (poNumbers.has(poNumber)) {
        report(caseId, `duplicate PO number ${poNumber}`);
      }
      poNumbers.add(poNumber);
    }

    if (caseFile.goods_receipt !== null) {
      const grNumber = caseFile.goods_receipt.gr_number;
      if (!/^GR-\d{4}$/.test(grNumber)) {
        report(caseId, `invalid goods receipt number format: ${grNumber}`);
      }
      if (grNumbers.has(grNumber)) {
        report(caseId, `duplicate goods receipt number ${grNumber}`);
      }
      grNumbers.add(grNumber);
    }

    const primaryInvoiceNumber = caseFile.invoice.invoice_number;
    if (!/^INV-\d{4}$/.test(primaryInvoiceNumber)) {
      report(caseId, `invalid invoice number format: ${primaryInvoiceNumber}`);
    }
    if (
      primaryInvoiceNumbers.has(primaryInvoiceNumber) ||
      allInvoiceNumbers.has(primaryInvoiceNumber)
    ) {
      report(caseId, `duplicate invoice number ${primaryInvoiceNumber}`);
    }
    primaryInvoiceNumbers.add(primaryInvoiceNumber);
    allInvoiceNumbers.add(primaryInvoiceNumber);

    for (const other of caseFile.other_invoices) {
      if (!/^INV-\d{4}$/.test(other.invoice_number)) {
        report(caseId, `invalid other invoice number format: ${other.invoice_number}`);
      }
      const intentionalExactCopy =
        other.invoice_number === primaryInvoiceNumber &&
        other.vendor_id === caseFile.invoice.vendor_id &&
        moneyEquals(other.total, caseFile.invoice.total) &&
        other.date === caseFile.invoice.date;
      if (intentionalExactCopy) {
        continue;
      }
      if (allInvoiceNumbers.has(other.invoice_number)) {
        report(caseId, `duplicate invoice number ${other.invoice_number} in other_invoices`);
      }
      allInvoiceNumbers.add(other.invoice_number);
    }
  }
}

function checkMixAndHoldout(index: readonly CaseIndexEntry[], report: Reporter): void {
  const counts = new Map<string, number>();
  const holdoutEntries = index.filter((entry) => entry.split === "holdout");
  const holdoutTypes = new Set<string>();

  for (const entry of index) {
    counts.set(entry.fault_type, (counts.get(entry.fault_type) ?? 0) + 1);
    if (entry.split === "holdout") {
      holdoutTypes.add(entry.fault_type);
    }
  }

  if (index.length !== EXPECTED_CASE_COUNT) {
    report("index", `expected ${EXPECTED_CASE_COUNT} index entries, found ${index.length}`);
  }

  for (const faultType of Object.keys(EXPECTED_MIX) as FaultType[]) {
    const actual = counts.get(faultType) ?? 0;
    if (actual !== EXPECTED_MIX[faultType]) {
      report(
        "index",
        `mix count for ${faultType}: expected ${EXPECTED_MIX[faultType]}, found ${actual}`,
      );
    }
    counts.delete(faultType);
  }
  for (const [faultType, actual] of counts) {
    report("index", `unexpected fault_type ${faultType} (${actual} case(s))`);
  }

  if (holdoutEntries.length !== EXPECTED_HOLDOUT_COUNT) {
    report(
      "index",
      `expected ${EXPECTED_HOLDOUT_COUNT} holdout cases, found ${holdoutEntries.length}`,
    );
  }
  if (holdoutEntries.length > 0 && holdoutTypes.size <= 1) {
    report("index", "holdout cases do not contain mixed fault types");
  }
}

function main(): void {
  const mismatches: string[] = [];
  const report: Reporter = (scope, message) => {
    mismatches.push(`${scope}: ${message}`);
  };

  const rootDir = fileURLToPath(new URL("..", import.meta.url));
  const worldPath = join(rootDir, "world.json");
  const indexPath = join(rootDir, "out", "index.json");
  const casesDir = join(rootDir, "out", "cases");

  if (!existsSync(worldPath)) {
    throw new Error(`Missing world file: ${worldPath}`);
  }
  if (!existsSync(indexPath)) {
    throw new Error(`Missing index file: ${indexPath}`);
  }
  if (!existsSync(casesDir)) {
    throw new Error(`Missing cases directory: ${casesDir}`);
  }

  const parsedWorld: unknown = JSON.parse(readFileSync(worldPath, "utf8"));
  const world = parsedWorld as World;
  const { itemBySku, vendorById } = checkWorld(world, report);

  const parsedIndex: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
  if (!Array.isArray(parsedIndex)) {
    throw new Error("out/index.json is not an array");
  }
  const index = parsedIndex as CaseIndexEntry[];
  const indexById = new Map<string, CaseIndexEntry>();
  for (const entry of index) {
    if (indexById.has(entry.id)) {
      report(entry.id, "duplicate id in out/index.json");
    } else {
      indexById.set(entry.id, entry);
    }
    if (entry.split !== "dev" && entry.split !== "holdout") {
      report(entry.id, `invalid split in out/index.json: ${String(entry.split)}`);
    }
  }

  const diskFiles = readdirSync(casesDir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  if (diskFiles.length !== EXPECTED_CASE_COUNT) {
    report("index", `expected ${EXPECTED_CASE_COUNT} case files, found ${diskFiles.length}`);
  }

  const cases: CaseFile[] = [];
  const seenCaseIds = new Set<string>();

  diskFiles.forEach((fileName, position) => {
    const baseId = fileName.replace(/\.json$/, "");
    const expectedId = `case-${String(position + 1).padStart(3, "0")}`;

    if (!/^case-\d{3}\.json$/.test(fileName)) {
      report(baseId, `unexpected case filename ${fileName}`);
      return;
    }
    if (baseId !== expectedId) {
      report(baseId, `expected filename ${expectedId}.json`);
    }

    let caseFile: CaseFile;
    try {
      const parsedCase: unknown = JSON.parse(readFileSync(join(casesDir, fileName), "utf8"));
      caseFile = parsedCase as CaseFile;
    } catch (error) {
      report(baseId, `could not parse JSON: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    const caseId = caseFile.id;
    if (caseId !== baseId) {
      report(baseId, `case.id ${caseId} does not match filename ${fileName}`);
    }
    if (seenCaseIds.has(caseId)) {
      report(caseId, `duplicate case id ${caseId}`);
    }
    seenCaseIds.add(caseId);
    cases.push(caseFile);

    checkCaseStructure(caseFile, itemBySku, vendorById, report);
    const detection = detectFaults(caseFile, world, report);
    checkTruth(caseFile, detection, report);

    const indexEntry = indexById.get(caseId);
    if (indexEntry === undefined) {
      report(caseId, "case is missing from out/index.json");
    } else {
      if (indexEntry.split !== caseFile.split) {
        report(caseId, `index split ${indexEntry.split} does not match case split ${caseFile.split}`);
      }
      if (indexEntry.fault_type !== detection.expectedFaultType) {
        report(
          caseId,
          `index fault_type ${String(indexEntry.fault_type)} does not match detected ${String(detection.expectedFaultType)}`,
        );
      }
    }
  });

  for (const entry of index) {
    if (!seenCaseIds.has(entry.id)) {
      report(entry.id, "index entry has no matching case file");
    }
  }

  checkUniqueIds(cases, report);
  checkMixAndHoldout(index, report);

  if (mismatches.length > 0) {
    console.error(`FAIL: ${mismatches.length} mismatch(es)`);
    for (const mismatch of mismatches) {
      console.error(`- ${mismatch}`);
    }
    process.exit(1);
  }

  console.log(`OK: ${cases.length} cases and ${index.length} index entries verified with no mismatches.`);
}

try {
  main();
} catch (error) {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
