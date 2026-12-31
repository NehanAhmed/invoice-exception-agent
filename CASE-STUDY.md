# Building an invoice exception workflow: catching AP invoice mismatches with fixed rules

**TL;DR**
- AP clerks manually check failed invoice matches, find who can fix them and write the first email.
- I built a rules-based workflow that checks synthetic invoices against POs, receipts, vendor records and processed invoices, reports faults, assigns an owner and action, and drafts allowed emails in SQLite.
- On synthetic data it scored 55/55 dev and 10/10 holdout, with 0 under-escalated and 0 exceptions passed as clean; holdout is small and lightly exposed; scores cover diagnosis only.

## 1. Problem

The user is an AP clerk. The PRD assumes an imaginary company receives over 1,000 vendor invoices a day. Invoices that fail PO and goods-receipt matching become exceptions; today the clerk finds the cause, decides who can fix it and writes to them, described as hours of work and waiting. This workflow only diagnoses exceptions and prepares drafts; it never pays, edits or sends.

## 2. Goals, non-goals, constraints

**Goals:** check invoices against PO, receipt, vendor master and processed invoices; log every fault; pick one owner and action; draft an email to buyer or warehouse for allowed faults; human approve/reject in CLI; save drafts in SQLite.

**Non-goals:** paying, editing amounts, changing bank details, sending without approval, a review queue, reply tracking, rechecking, vendor follow-up, identity checks, any LLM step.

**Constraints:** all data synthetic; one currency; 2% price tolerance (increases only); quantity tolerance 0; 30-day duplicate window; bank change, duplicates, vendor mismatch and ambiguity always escalate; duplicate/prior-billing checks use processed invoices only, not the same batch; writes only its diagnosis file and draft database.

## 3. Approach

```mermaid
flowchart LR
  A["Synthetic ERP JSON"] --> B["diagnose<br/>src/helper.ts"]
  B --> C["findings + severity<br/>owner + action"]
  C --> D["out/invoice-diagnoses.json<br/>vs key"]
  C --> E["templates<br/>pending rows in approvals.db"]
  E --> F["CLI list/approve/reject<br/>send mocked"]
```

`src/mock-erp.ts` loads synthetic invoices, POs, receipts, vendors, items and processed invoices from JSON. `diagnose` in `src/helper.ts` runs fixed checks for missing PO or receipt, price variance, over-billed quantity, duplicates, bank change, vendor identity and ambiguity, recording every finding. A severity order picks one owner and action: sensitive faults escalate, clean invoices get no action, and allowed faults get an email draft. Drafts use fixed templates in `src/draft-email.ts` and are saved as pending rows in `approvals.db` (SQLite via `node:sqlite`), addressed to the buyer or warehouse. The CLI lists, approves or rejects drafts; approval calls a mocked send, and `src/compare.ts` scores classes, owner, action, under-escalations and per-class counts against the answer key.

## 4. Key decisions

**Rules, not an LLM, for diagnosis.** Structured fields map to explicit checks. Downside: only predefined classes are caught. I knew this fit because each answer-key class maps to a rule in `src/helper.ts`. I rejected LLM inspection.

**Templates, not an LLM, for drafting.** I knew inputs were structured: findings hold invoice details and fault text, so templates avoid invented numbers and block drafting if any fault escalates. Downside: rigid wording, four classes only, and one escalating fault blocks the email. I rejected LLM drafting.

**SQLite for pending drafts.** Drafts and status must survive between CLI runs without a server. Downside: a local single-file store, no multi-user queue or review UI. `openDb` reopens the same database and `INSERT OR IGNORE` prevents duplicates on reruns. I rejected Redis (needs a server) and Redux (UI cache). Not about data size.

## 5. What failed

1. **False near-duplicates.** Log-24 reports 6 cases on generated dev. The rule used OR with a fuzzy total match; it now requires same vendor, total and date window. Covered by duplicate-near checks: 4 dev occurrences, 1 holdout, 0 missed/extra.
2. **Bank change missed when PO missing.** Example INV-2002. An early return skipped later checks; I removed it so vendor checks always run. Covered by 8 dev bank-change occurrences, all passing.
3. **12x unit-of-measure shift missed.** Examples INV-2042 (dev), INV-2025 (holdout): quantity /12 and price x12 keep the line total. No check existed; I added `isUomShift` and `checkAmbiguous`, skipping price/quantity checks on that SKU. Covered by ambiguous cases: 6 dev, 1 holdout.
4. **Previously billed quantity ignored.** Example INV-H013: 100 units already billed on INV-H913, this invoice bills 40 more. The check compared only current invoice to receipt; I added prior non-duplicate invoices on the same PO. Covered by 11 dev and 2 holdout quantity-over-billed occurrences.
5. **Zero PO price passed clean.** Example INV-H004 has PO price 0. `comparePrice` skipped non-positive prices; it now emits ambiguous, which escalates. Covered by INV-H004 and other ambiguous cases.

## 6. Results

Scores are synthetic and cover diagnosis only, not drafting or approval (log-30). Generated dev (40): 30/40 first logged, then 38/40, then 40/40. That step changed policy: the key moved 2 generated cases (INV-2001, INV-2039; vendor name/tax mismatch) from draft email to escalation, so 40/40 is not a clean before-and-after on an unchanged key. First 5 edge cases: 43/45 with those 40 (not in logs). The 55-case set has no original baseline; log-28 records an intermediate 53/55 during fixes. Final dev 55/55 (40 generated + 15 hand-written), holdout 10/10, reported separately. Holdout: 10 cases from the same generator; small, lightly exposed, no missing-PO or vendor-mismatch case.

No auto-approval. Under-escalated: 0/55 dev, 0/10 holdout. Exceptions passed as clean: 0/43 dev exceptions and 0/8 holdout. The eval checks owner but prints no owner line; 0 owner mismatches on dev (55) and holdout (10). Human edit rate: not measured (no edit feature). Cost per exception: no LLM, so no model API cost; other costs not measured.

Per-class accuracy, each class once per invoice, 0 missed and 0 extra:

| Class | Dev found/expected | Holdout found/expected |
|---|---:|---:|
| bank_change | 8/8 | 1/1 |
| duplicate_exact | 4/4 | 1/1 |
| duplicate_near | 4/4 | 1/1 |
| ambiguous | 6/6 | 1/1 |
| vendor_name_or_tax_mismatch | 3/3 | 0/0 |
| missing_po | 3/3 | 0/0 |
| price_variance | 12/12 | 2/2 |
| quantity_over_billed | 11/11 | 2/2 |
| missing_receipt | 4/4 | 1/1 |

## 7. Limits and next steps

Synthetic data only; one currency. Only price increases over 2% flag. Duplicate/prior-billing checks use processed invoices only, not the same batch. Writes only diagnosis file and draft database. Escalations only in diagnosis file; no review queue, assignment or UI. Sending mocked, drafts go to buyer or warehouse, not vendor; no reply tracking, rechecking, vendor follow-up or identity check. Undefined exception types unhandled. Time saved not measured.

Next: review queue, real email, reply tracking/rechecking, time-saved measurement, maybe an LLM for unmodelled exceptions (draft plan, not built).

## 8. What I learned

- Early returns can silently skip safety checks; bank-change checks must run even when PO is missing.
- Decide escalation policy before tests; vendor-mismatch policy moved two generated cases in the key.
- Normalize text before comparing; whitespace/case in invoice numbers skipped a duplicate check.
- Templates fit structured fields; use an LLM only where input is unpredictable.

## How I used AI

AI helped with policies, data generator, eval runner, edge cases and much of the code. [TODO: what I wrote myself.]

## 9. Links

- Repo: [https://github.com/NehanAhmed/invoice-exception-agent](https://github.com/NehanAhmed/invoice-exception-agent) (branch `llm-draft-step`)
- Demo: [TODO]
- Sample trace: [out/invoice-diagnoses.json](https://github.com/NehanAhmed/invoice-exception-agent/blob/llm-draft-step/out/invoice-diagnoses.json)
- Eval: [src/compare.ts](https://github.com/NehanAhmed/invoice-exception-agent/blob/llm-draft-step/src/compare.ts) with runner [src/index.ts](https://github.com/NehanAhmed/invoice-exception-agent/blob/llm-draft-step/src/index.ts), run `pnpm execute` or `pnpm execute --holdout`; key: [erp-data/answer_key.json](https://github.com/NehanAhmed/invoice-exception-agent/blob/llm-draft-step/erp-data/answer_key.json)

---

## Conflicts found

- **Data source:** the draft describes the ERP data as real; the PRD, launch-notes, generator and data files all say synthetic. I used synthetic throughout.
- **Root cause:** the draft says the workflow finds root causes; the code matches fixed rules and reports mismatches and ambiguities, so I avoided root-cause wording.
- **Combined score:** the draft combines dev and holdout into one score; the prompt and eval output split this into dev 55/55 and holdout 10/10.
- **Sending and recipients:** the draft implies an email is sent to the recipient; the PRD, launch-notes and code say drafts stay pending until a human approves, sending is mocked, and drafts go to the buyer or warehouse, not the vendor. The code action label `draft_vendor_email` is misleading because `src/draft-email.ts` addresses buyer or warehouse contacts.
- **Escalation and answer key:** log-24 says the workflow escalated two vendor-mismatch cases while the key expected a vendor email; log-26 says escalation became policy and the generator/key were regenerated. Current key has INV-2001 and INV-2039 escalating, matching your note. Separately, commit `1d97613` changed hand case INV-H014 from `price_variance` to `clean`; no log explains this third answer-key change.
- **Log-28 failure count:** log-28 says the score went from 53/55 to 55/55 and failures from 3 to 0, but 53/55 means 2 failures. Log-28 also says "Score: 53/55" while your note says the 55-case set has no original baseline; I treated 53/55 as an intermediate fix run, not a baseline.
- **Older log plan:** log-29 says "Next: The LLM draft", while log-30 records the final decision "no LLM." I treated log-29 as superseded.
- **Authorship:** the draft says "I wrote" the hand cases; log-30 says the 15 targeted edge cases were written with AI help, and your prompt says AI helped with the edge cases. The split of human vs AI work needs your own [TODO].
- **Not in logs:** the 43/45 first-five-edge-case score comes from your prompt, not the logs. I included it as stated.

## [TODO]s

- Demo link.
- What I wrote myself (for the "How I used AI" note).
- Confirm whether any README or standalone eval file should be linked; I linked `src/compare.ts` plus its runner in `src/index.ts` because no separate eval file exists.
- Record actual human time or cost if you want to publish either; neither is measured.

## Claims to verify before publishing

- Verify the third answer-key change for INV-H014 (`price_variance` to `clean`) was intentional; the current key says its price is 6.78% below the PO, which the rules allow.
- Verify the 43/45 first-five edge-case score and that the 55-case set truly had no original baseline, since log-28 shows 53/55.
- Verify the repo and branch links are public and point to the version you want readers to see.
- Verify what you wrote yourself and what AI wrote before publishing the "How I used AI" note.
- Keep the problem number labeled as an assumed volume in the imaginary company; do not present it as a measured customer number.
- Verify how much the holdout was exposed before calling it lightly exposed in public.
- Confirm whether the `draft_vendor_email` action name should be renamed or explained, because the actual recipients are the buyer and warehouse.
- Do not describe the workflow as an AI agent, as finding root causes, or as ready for production; the code uses fixed rules with no LLM.
