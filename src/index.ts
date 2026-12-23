import { diagnose, makeErp } from "./helper.ts";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { BANK_DETAIL_CHANGE_MUST_ALWAYS_ESCALATE, DUPLICATE_WINDOW_DAYS, PRICE_TOLERANCE_PCT, QUANTITY_TOLERANCE } from './policy.ts'
import { type ToleranceRules, type CaseFile } from "./types.ts";
import { fileURLToPath } from "node:url";

async function loadAllJsonFiles(dirPath: string): Promise<CaseFile[]> {
    const entries = await readdir(dirPath);
    const jsonFiles = entries.filter((file) => file.endsWith(".json"));

    const results = await Promise.all(
        jsonFiles.map(async (file) => {
            const fullPath = join(dirPath, file);
            const raw = await readFile(fullPath, "utf-8");
            return JSON.parse(raw) as CaseFile;
        })
    );
    return results;
}
const root = fileURLToPath(new URL("..", import.meta.url));
const cases = await loadAllJsonFiles(join(root, "out", "cases"))

cases.forEach((caseFile) => {
    const erp = makeErp(caseFile);
    const rules:ToleranceRules = {price_tolerance_pct:PRICE_TOLERANCE_PCT,bank_detail_change_always_escalates:BANK_DETAIL_CHANGE_MUST_ALWAYS_ESCALATE,duplicate_window_days:DUPLICATE_WINDOW_DAYS,quantity_tolerance:QUANTITY_TOLERANCE} 
    const diagnosis = diagnose(erp,rules);
    console.log(`Case ID: ${caseFile.id}`);
    console.log(`Diagnosis: ${JSON.stringify(diagnosis, null, 1)}`);
    console.log("--------------------------------------------------");
})
