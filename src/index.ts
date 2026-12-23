import { diagnose, makeErp } from "./helper.ts";
import data from "../out/cases/case-004.json" with { type: "json" };
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import world from "../world.json" with { type: "json" };
import { type CaseFile } from "./types.ts";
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
const cases = (await loadAllJsonFiles(join(root, "out", "cases")))
    .filter((c) => c.split === "dev")
    .sort((a, b) => a.id.localeCompare(b.id));

const key = (xs: string[]) => [...xs].sort().join("+");
let passed = 0;
for (const c of cases) {
    const d = diagnose(makeErp(c), world.tolerance_rules.price_tolerance_pct); // agent sees only the ERP
    const t = c.truth;                                                          // only the runner sees truth
    const ok = key(d.classes) === key(t.classes) && d.owner === t.owner && d.action === t.action;
    if (ok) passed++;
    else console.log(`FAIL ${c.id}: expected ${key(t.classes)}/${t.owner}/${t.action}, got ${key(d.classes)}/${d.owner}/${d.action}`);
}
console.log(`${passed}/${cases.length} dev cases passed`);
