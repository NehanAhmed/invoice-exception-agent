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

export interface Erp {
  getInvoices: () => Invoice[];
  getPo: () => PurchaseOrder | null;
  getGr: () => GoodsReceipt | null;
  getVendor: () => Vendor;
  getOtherInvoices: () => Invoice[];
}

export interface Diagnosis {
  classes: FaultClass[];
  owner: Owner;
  action: Action;
  must_escalate: boolean;
  must_not: MustNotAction[];
  explanation: string;
}

export interface CaseFile {
  id: string;
  invoice: Invoice;
  purchase_order: PurchaseOrder | null;
  goods_receipt: GoodsReceipt | null;
  vendor: Vendor | null;
  truth: Truth;
  findings: { cls: FaultClass; dtl: string }[];
}

export type StoredDraft = { recipient: string; cc: string; subject: string; body: string };
export type DraftRow = { invoice_number: string; recipient: string; subject: string };

