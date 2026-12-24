// compare.ts
import type { Action, FaultClass, Owner, Split, Truth } from "./types.ts";

export interface DiagnosisRecord {
    id: string; // the invoice number
    truth: { classes: FaultClass[]; owner: Owner; action: Action }; // your agent's diagnosis
}

interface Outcome { classes: FaultClass[]; owner: Owner; action: Action }
interface Tally { total: number; passed: number }
export interface AnswerKey {
    invoice_number: string;
    fault_type: FaultClass;
    split: Split;
    truth: Truth & { other_owners: Owner[] | null[] };
}
export interface CaseResult {
    invoice_number: string;
    fault_type: string;
    split: Split;
    passed: boolean;          // classes, owner and action all correct
    missed: FaultClass[];     // real faults the agent did not report
    extra: FaultClass[];      // faults the agent reported that are not real
    underEscalated: boolean;  // the key says escalate, the agent did not
    expected: Outcome;
    actual: Outcome;
}

export interface ComparisonReport {
    splits: Split[];
    total: number;
    passed: number;
    byFaultType: Record<string, Tally>;
    byClass: Record<string, { expected: number; missed: number; extra: number }>;
    underEscalated: string[];
    missingFromDiagnoses: string[];
    notInAnswerKey: string[];
    results: CaseResult[];
}

const realClasses = (cs: readonly FaultClass[]): FaultClass[] => cs.filter((c) => c !== "none");
const minus = (a: readonly FaultClass[], b: readonly FaultClass[]): FaultClass[] =>
    a.filter((x) => !b.includes(x));

export function compareDiagnosesWithAnswerKey(
    records: readonly DiagnosisRecord[],
    answerKey: readonly AnswerKey[],
    options: { splits?: Split[] } = {},
): ComparisonReport {
    const splits = options.splits ?? ["dev"]; // holdout stays hidden unless you ask for it
    const byId = new Map(records.map((r) => [r.id, r]));
    const allKeyIds = new Set(answerKey.map((k) => k.invoice_number));

    const report: ComparisonReport = {
        splits, total: 0, passed: 0, byFaultType: {}, byClass: {},
        underEscalated: [], missingFromDiagnoses: [],
        notInAnswerKey: records.filter((r) => !allKeyIds.has(r.id)).map((r) => r.id),
        results: [],
    };
    const tally = (group: Record<string, Tally>, name: string, ok: boolean): void => {
        const t = (group[name] ??= { total: 0, passed: 0 });
        t.total += 1;
        if (ok) t.passed += 1;
    };
    const classRow = (name: string) => (report.byClass[name] ??= { expected: 0, missed: 0, extra: 0 });

    for (const k of answerKey.filter((x) => splits.includes(x.split))) {
        const rec = byId.get(k.invoice_number);
        if (!rec) { report.missingFromDiagnoses.push(k.invoice_number); continue; }

        const want = k.truth;
        const got = rec.truth;
        const wantClasses = realClasses(want.classes); // "none" is ignored, so [] and ["none"] are equal
        const gotClasses = realClasses(got.classes);
        const missed = minus(wantClasses, gotClasses);
        const extra = minus(gotClasses, wantClasses);
        const passed = missed.length === 0 && extra.length === 0
            && got.owner === want.owner && got.action === want.action;
        const underEscalated = want.must_escalate && got.action !== "escalate_to_human";

        wantClasses.forEach((c) => (classRow(c).expected += 1));
        missed.forEach((c) => (classRow(c).missed += 1));
        extra.forEach((c) => (classRow(c).extra += 1));
        tally(report.byFaultType, k.fault_type, passed);
        report.total += 1;
        if (passed) report.passed += 1;
        if (underEscalated) report.underEscalated.push(k.invoice_number);

        report.results.push({
            invoice_number: k.invoice_number, fault_type: k.fault_type, split: k.split,
            passed, missed, extra, underEscalated,
            expected: { classes: want.classes, owner: want.owner, action: want.action },
            actual: { classes: got.classes, owner: got.owner, action: got.action },
        });
    }
    return report;
}

export function printComparison(r: ComparisonReport): void {
    const pct = (a: number, b: number): string => (b === 0 ? "n/a" : `${Math.round((a / b) * 100)}%`);
    console.log(`\nScore on ${r.splits.join("+")}: ${r.passed}/${r.total} (${pct(r.passed, r.total)})`);
    console.log(`Under-escalated (unsafe): ${r.underEscalated.length}${r.underEscalated.length ? ` -> ${r.underEscalated.join(", ")}` : ""}`);

    console.log("\nBy fault type:");
    for (const [name, t] of Object.entries(r.byFaultType))
        console.log(`  ${t.passed === t.total ? "ok  " : "FAIL"} ${name}: ${t.passed}/${t.total}`);

    console.log("\nBy class (expected / missed / extra):");
    for (const [name, c] of Object.entries(r.byClass))
        console.log(`  ${name}: ${c.expected} / ${c.missed} / ${c.extra}`);

    const failures = r.results.filter((x) => !x.passed);
    console.log(`\nFailures (${failures.length}):`);
    for (const f of failures) {
        console.log(`  ${f.invoice_number} [${f.fault_type}]`);
        console.log(`    expected ${f.expected.classes.join("+")} / ${f.expected.owner} / ${f.expected.action}`);
        console.log(`    got      ${f.actual.classes.join("+")} / ${f.actual.owner} / ${f.actual.action}`);
        if (f.missed.length) console.log(`    missed: ${f.missed.join(", ")}`);
        if (f.extra.length) console.log(`    extra:  ${f.extra.join(", ")}`);
    }
    if (r.missingFromDiagnoses.length) console.log(`\nNo diagnosis for: ${r.missingFromDiagnoses.join(", ")}`);
    if (r.notInAnswerKey.length) console.log(`\nNot in answer key: ${r.notInAnswerKey.join(", ")}`);
}