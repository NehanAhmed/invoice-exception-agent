import { parseArgs } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import { diagnose, sendEmail } from "./helper.ts";
import { BANK_DETAIL_CHANGE_MUST_ALWAYS_ESCALATE, DUPLICATE_WINDOW_DAYS, PRICE_TOLERANCE_PCT, QUANTITY_TOLERANCE } from "./policy.ts";
import type { DraftRow, StoredDraft, ToleranceRules } from "./types.ts";
import { createERP, type MockErp } from "./mock-erp.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { compareDiagnosesWithAnswerKey, printComparison } from "./compare.ts";
import { openDb, queueDrafts } from "./queue-drafts.ts";

const contacts = { buyer: "buyer@company.example", warehouse: "warehouse@company.example" };

const loadAnswerKey = () =>
    JSON.parse(readFileSync(new URL("../erp-data/answer_key.json", import.meta.url), "utf-8"));


function listDrafts(db: DatabaseSync): void {
    const rows = db
        .prepare("SELECT invoice_number, recipient, subject FROM drafts WHERE status = 'pending' ORDER BY invoice_number")
        .all() as unknown as DraftRow[];

    if (rows.length === 0) {
        console.log("No pending drafts.");
        return;
    }

    console.log(`\n${rows.length} pending drafts:\n`);
    for (const row of rows) {
        console.log(`${row.invoice_number}  →  ${row.recipient}  |  ${row.subject}`);
    }
}
function approveDraft(db: DatabaseSync, invoiceNumber: string): void {
    const approved = db.prepare(
        `UPDATE drafts SET status = 'approved', decided_at = datetime('now')
         WHERE invoice_number = ? AND status = 'pending'`,
    ).run(invoiceNumber);

    if (approved.changes === 0) {
        console.log(`No pending draft for ${invoiceNumber}`);
        return;
    }

    const draft = db.prepare("SELECT * FROM drafts WHERE invoice_number = ?")
        .get(invoiceNumber) as unknown as StoredDraft;

    sendEmail(draft);
    db.prepare("UPDATE drafts SET status = 'sent' WHERE invoice_number = ?").run(invoiceNumber);

}
function rejectDraft(db: DatabaseSync, invoiceNumber: string, reason: string): void {
    const rows = db.prepare(`
        UPDATE drafts
SET status = 'rejected', reason = ?, decided_at = datetime('now')
WHERE invoice_number = ? AND status = 'pending';
        `)

    rows.run(reason, invoiceNumber)

}

function runDiagnosis(db: DatabaseSync, split: "dev" | "holdout"): void {
    const erp: MockErp = createERP();
    const rules: ToleranceRules = {
        price_tolerance_pct: PRICE_TOLERANCE_PCT,
        bank_detail_change_always_escalates: BANK_DETAIL_CHANGE_MUST_ALWAYS_ESCALATE,
        duplicate_window_days: DUPLICATE_WINDOW_DAYS,
        quantity_tolerance: QUANTITY_TOLERANCE,
    };
    const records = diagnose(erp, rules);

    const outputDir = new URL("../out/", import.meta.url);
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(new URL("invoice-diagnoses.json", outputDir), JSON.stringify(records, null, 2) + "\n", "utf8");

    printComparison(compareDiagnosesWithAnswerKey(records, loadAnswerKey(), { splits: [split] }));
    console.log(`${queueDrafts(db, records, contacts)} new drafts queued`);
}

function main(): void {
    const { values } = parseArgs({
        options: {
            holdout: { type: "boolean" },
            list: { type: "boolean" },
            approve: { type: "string" },
            reject: { type: "string" },
            reason: { type: "string" },
        },
    });

    const commands = [values.list, values.approve, values.reject].filter((v) => v !== undefined);
    if (commands.length > 1) throw new Error("Use only one of --list, --approve, --reject");

    const db = openDb();
    try {
        if (values.list) return listDrafts(db);
        if (values.approve !== undefined) return approveDraft(db, values.approve);
        if (values.reject !== undefined) {
            if (!values.reason?.trim()) throw new Error("--reject needs --reason");
            return rejectDraft(db, values.reject, values.reason.trim());
        }
        runDiagnosis(db, values.holdout ? "holdout" : "dev");
    } finally {
        db.close();
    }
}

main();