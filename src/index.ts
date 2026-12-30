import { diagnose } from "./helper.ts";
import { BANK_DETAIL_CHANGE_MUST_ALWAYS_ESCALATE, DUPLICATE_WINDOW_DAYS, PRICE_TOLERANCE_PCT, QUANTITY_TOLERANCE } from './policy.ts'
import { type ToleranceRules } from "./types.ts";

import { createERP, type MockErp } from "./mock-erp.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { compareDiagnosesWithAnswerKey, printComparison } from "./compare.ts";
import { openDb, queueDrafts } from "./queue-drafts.ts";

const contacts = { buyer: "buyer@company.example", warehouse: "warehouse@company.example" };

const loadAnswerKey = () =>
    JSON.parse(
        readFileSync(new URL(`../erp-data/answer_key.json`, import.meta.url), "utf-8"),
    );
function main() {
    const erp: MockErp = createERP();
    const rules: ToleranceRules = { price_tolerance_pct: PRICE_TOLERANCE_PCT, bank_detail_change_always_escalates: BANK_DETAIL_CHANGE_MUST_ALWAYS_ESCALATE, duplicate_window_days: DUPLICATE_WINDOW_DAYS, quantity_tolerance: QUANTITY_TOLERANCE }
    const split = process.argv.includes("--holdout") ? "holdout" : "dev";
    const records = diagnose(erp, rules);
    const outputDir = new URL("../out/", import.meta.url);

    mkdirSync(outputDir, { recursive: true });
    writeFileSync(
        new URL("invoice-diagnoses.json", outputDir),
        JSON.stringify(records, null, 2) + "\n",
        "utf8",
    );


    const report = compareDiagnosesWithAnswerKey(records, loadAnswerKey(), { splits: [split] });
    printComparison(report);
    const db = openDb();
    const added = queueDrafts(db, records, contacts);
    console.log(`${added} new drafts queued`);
    db.close();
}
main();