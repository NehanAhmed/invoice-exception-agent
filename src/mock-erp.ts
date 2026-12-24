import { readFileSync } from "node:fs";
import type {
  GoodsReceipt,
  Invoice,
  Item,
  PurchaseOrder,
  Role,
  ToleranceRules,
  Vendor,
} from "./types.ts";

export interface MockErp {
  getInvoices: () => Invoice[];
  getProcessedInvoices: () => Invoice[];
  getOtherInvoices: () => Invoice[];
  getPurchaseOrders: () => PurchaseOrder[];
  getGoodsReceipts: () => GoodsReceipt[];
  getVendors: () => Vendor[];
  getItems: () => Item[];
  getRoles: () => Role[];
  getToleranceRules: () => ToleranceRules;
}

const loadJson = <T>(filename: string): T =>
  JSON.parse(
    readFileSync(new URL(`../mock-erp-data/${filename}`, import.meta.url), "utf-8"),
  ) as T;

export const createErp = (): MockErp => {
  const invoices = loadJson<Invoice[]>("invoices.json");
  const processedInvoices = loadJson<Invoice[]>("processed_invoices.json");
  const purchaseOrders = loadJson<PurchaseOrder[]>("purchase_orders.json");
  const goodsReceipts = loadJson<GoodsReceipt[]>("goods_receipts.json");
  const vendors = loadJson<Vendor[]>("vendors.json");
  const items = loadJson<Item[]>("items.json");
  const roles = loadJson<Role[]>("roles.json");
  const toleranceRules = loadJson<ToleranceRules>("tolerance_rules.json");

  return {
    getInvoices: () => invoices,
    getProcessedInvoices: () => processedInvoices,
    getOtherInvoices: () => processedInvoices,
    getPurchaseOrders: () => purchaseOrders,
    getGoodsReceipts: () => goodsReceipts,
    getVendors: () => vendors,
    getItems: () => items,
    getRoles: () => roles,
    getToleranceRules: () => toleranceRules,
  };
};

export const createERP = createErp;
