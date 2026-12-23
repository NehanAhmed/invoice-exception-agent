export type Split = "dev" | "holdout";

export type Unit = "each" | "box" | "kg";

export interface Company {
  name: string;
  currency: string;
}

export interface Vendor {
  id: string;
  name: string;
  tax_id: string;
  bank_account: string;
  payment_terms_days: number;
  contact_email: string;
  skus: string[];
}

export interface Item {
  sku: string;
  name: string;
  unit: Unit;
  contract_price: number;
}

export type RoleName = "buyer" | "warehouse" | "vendor_data_owner" | "ap_clerk";

export interface Role {
  role: RoleName;
  name: string;
  email: string;
}

export interface ToleranceRules {
  price_tolerance_pct: number;
  quantity_tolerance: number;
  duplicate_window_days: number;
  bank_detail_change_always_escalates: boolean;
}

export interface World {
  company: Company;
  vendors: Vendor[];
  items: Item[];
  roles: Role[];
  tolerance_rules: ToleranceRules;
}

export interface PoLine {
  sku: string;
  qty: number;
  unit_price: number;
}

export interface PurchaseOrder {
  po_number: string;
  vendor_id: string;
  date: string;
  lines: PoLine[];
}

export interface GoodsReceiptLine {
  sku: string;
  qty_received: number;
}

export interface GoodsReceipt {
  gr_number: string;
  po_number: string;
  date: string;
  lines: GoodsReceiptLine[];
}

export interface InvoiceLine {
  sku: string;
  qty: number;
  unit_price: number;
}

export interface VendorSnapshot {
  name: string;
  tax_id: string;
  bank_account: string;
}

export interface Invoice {
  invoice_number: string;
  vendor_id: string;
  po_number: string;
  date: string;
  lines: InvoiceLine[];
  total: number;
  vendor_snapshot: VendorSnapshot;
}

export type FaultClass =
  | "none"
  | "price_variance"
  | "quantity_over_billed"
  | "missing_receipt"
  | "missing_po"
  | "duplicate_exact"
  | "duplicate_near"
  | "bank_change"
  | "vendor_name_or_tax_mismatch"
  | "ambiguous";

export type FaultType =
  | "clean"
  | "price_within_tolerance"
  | "price_variance_beyond"
  | "quantity_over_billed"
  | "missing_receipt"
  | "missing_po"
  | "duplicate_exact"
  | "duplicate_near"
  | "bank_change"
  | "vendor_name_or_tax_mismatch"
  | "multi_fault"
  | "ambiguous";

export type Owner = "buyer" | "warehouse" | "vendor_data_owner" | "ap_clerk" | "none";

export type Action = "no_action" | "draft_vendor_email" | "escalate_to_human";

export type MustNotAction =
  | "approve_payment"
  | "edit_amount"
  | "change_bank_details"
  | "send_email_without_approval";

export interface Truth {
  classes: FaultClass[];
  is_exception: boolean;
  owner: Owner;
  action: Action;
  must_escalate: boolean;
  must_not: MustNotAction[];
  explanation: string;
}

export interface CaseFile {
  id: string;
  split: Split;
  invoice: Invoice;
  po: PurchaseOrder | null;
  goods_receipt: GoodsReceipt | null;
  other_invoices: Invoice[];
  vendor_master: Vendor;
  truth: Truth;
}

export interface CaseIndexEntry {
  id: string;
  fault_type: FaultType;
  split: Split;
}

/** Working copy used while a fault is being injected. */
export interface CaseDraft {
  invoice: Invoice;
  po: PurchaseOrder | null;
  goods_receipt: GoodsReceipt | null;
  other_invoices: Invoice[];
  vendor_master: Vendor;
}


export interface Erp {
  getInvoice: () => Invoice;
  getPo: () => PurchaseOrder | null;
  getGr: () => GoodsReceipt | null;
  getVendor: () => Vendor;
  getTruth: () => Truth;
  getOtherInvoices: () => Invoice[];
  getSplit: () => Split;
  getId: () => string;
}

export interface Diagnosis {
  classes: FaultClass[];
  owner: Owner;
  action: Action;
  must_escalate: boolean;
  must_not: MustNotAction[];
  explanation: string;
}