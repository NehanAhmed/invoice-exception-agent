import { DatabaseSync } from "node:sqlite";
import { draftEmail, type DraftInput } from "./draft-email.ts";
import type { CaseFile } from "./types.ts";

export function openDb(file = "approvals.db"): DatabaseSync {
    const db = new DatabaseSync(file);
    db.exec(`
        CREATE TABLE IF NOT EXISTS drafts (
            invoice_number TEXT PRIMARY KEY,
            recipient      TEXT NOT NULL,
            cc             TEXT NOT NULL DEFAULT '[]',
            subject        TEXT NOT NULL,
            body           TEXT NOT NULL,
            status         TEXT NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending','approved','rejected','sent')),
            reason         TEXT,
            decided_at     TEXT
        )`);
    return db;
}

/** Saves a pending draft for each record that needs one. Safe to rerun. */
export function queueDrafts(db: DatabaseSync, records: CaseFile[], contacts: DraftInput["contacts"]): number {
    const insert = db.prepare(
        `INSERT OR IGNORE INTO drafts (invoice_number, recipient, cc, subject, body)
         VALUES (?, ?, ?, ?, ?)`,
    );
    let added = 0;

    for (const r of records) {
        if (r.truth.action !== "draft_vendor_email") continue;

        const draft = draftEmail({
            invoiceNumber: r.invoice.invoice_number,
            poNumber: r.invoice.po_number,
            vendorName: r.invoice.vendor_snapshot.name,
            total: r.invoice.total,
            findings: r.findings,
            contacts,
        });
        const result = insert.run(
            r.invoice.invoice_number, draft.to, JSON.stringify(draft.cc), draft.subject, draft.body,
        );
        added += Number(result.changes);
    }
    return added;
}