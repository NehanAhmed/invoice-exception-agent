import { diagnose, makeErp } from "./helper.ts";
import data from "../out/cases/case-004.json" with { type: "json" };
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import world from "../world.json" with { type: "json" };
import { type CaseFile } from "./types.ts";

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

const jsonFiles = await loadAllJsonFiles("D:/agent-playground/01-problem-1-mid/out/cases")
jsonFiles.forEach((caseFile) => {
    const erp = makeErp(caseFile);
    const diagnosis = diagnose(erp, world.tolerance_rules.price_tolerance_pct);
    console.log(`Case ID: ${caseFile.id}`);
    console.log(`Diagnosis: ${JSON.stringify(diagnosis, null, 2)}`);
    console.log("--------------------------------------------------");
})
