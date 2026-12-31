# Invoice Exception Workflow

A rules-based invoice exception workflow (no LLM): checks synthetic invoices against POs, goods receipts, vendor records and processed invoices, then takes no action, escalates or drafts an email.

## Result

Dev: 55/55 (40 generated + 15 hand-written). Holdout: 10/10. Under-escalated: 0. All data is synthetic; the holdout is small and lightly exposed, and the scores cover diagnosis only. See [CASE-STUDY.md](CASE-STUDY.md).

## How it works

```mermaid
flowchart LR
  I[Invoice] --> D[Diagnoser]
  D --> N[No action]
  D --> E[Escalate]
  D --> R[Draft email]
  R --> A[Approval]
  A --> M[Mock send]
```

## Fault types

Owner is the first matching row; any escalating fault escalates the invoice.

| Fault | Owner | Action |
|---|---|---|
| `bank_change` | `vendor_data_owner` | Escalate |
| `duplicate_exact` | `ap_clerk` | Escalate |
| `duplicate_near` | `ap_clerk` | Escalate |
| `ambiguous` | `buyer` | Escalate |
| `vendor_name_or_tax_mismatch` | `vendor_data_owner` | Escalate |
| `missing_po` | `buyer` | Draft |
| `price_variance` | `buyer` | Draft |
| `quantity_over_billed` | `warehouse` | Draft |
| `missing_receipt` | `warehouse` | Draft |
| clean | `none` | No action |

Drafts go to the buyer or warehouse, not the vendor. No payments, edits or bank changes; sending is mocked.

## Quick start

Prerequisites: Node >= 20 (from `package.json`) and pnpm.

```bash
pnpm install
```

Data is checked in under `erp-data/`. To rebuild it, run the generator, then the mixer, then the verifier:

```bash
pnpm exec tsx generator/generate-erp-data.ts
pnpm exec tsx generator/mixer.ts
pnpm exec tsx generator/verify-erp-data.ts erp-data
```

Then run the workflow:

```bash
pnpm execute
```

## Commands

```bash
pnpm execute                              # diagnose dev split
pnpm execute --holdout                    # diagnose holdout split
pnpm execute --list                       # list pending drafts
pnpm execute --approve <invoice-number>   # approve one draft (mock send)
pnpm execute --reject <invoice-number> --reason "<reason>"
```

## Project structure

- `src/index.ts` — CLI entry.
- `src/helper.ts` — rules, owner/action, mock send.
- `src/draft-email.ts` — buyer/warehouse templates.
- `src/queue-drafts.ts` — SQLite queue (`approvals.db`).
- `src/compare.ts` — answer-key comparison.
- `src/mock-erp.ts` — loads synthetic JSON.
- `src/policy.ts` — tolerance constants.
- `src/types.ts` — shared types.
- `generator/generate-erp-data.ts` — generates base data.
- `generator/mixer.ts` — merges hand cases.
- `generator/verify-erp-data.ts` — validates data and key.
- `erp-data/` — synthetic data and key.
- `CASE_STUDY.md` — full write-up.

## Limitations

- Synthetic data only; one currency; no real company invoices.
- Price increases over 2% only; quantity tolerance 0; duplicate window 30 days.
- Duplicate/prior-billing checks use processed invoices only, not the same batch.
- Escalations appear only in `out/invoice-diagnoses.json`; no review queue.
- Sending is mocked; no reply tracking, rechecking, vendor follow-up or identity checks.

## How I used AI

AI helped with the policies, data generator, eval runner, edge cases and much of the code. I Wrote the things that i consider important and things that need attentions such as the diagnoser. But i just focused on writing a rough draft and made it good using AI. SO yeah i did a lot of thinking and code logics and features thinking and also wrote some code and AI wrote the much of code.

## Links

- Case study: [CASE-STUDY.md](CASE-STUDY.md)
- Portfolio page: https://nehan.site/projects/invoice-exception-workflow

---

## Conflicts and notes

- **Node version:** `package.json` declares `engines.node >=20`, but `src/queue-drafts.ts` imports `node:sqlite`, which Node 20 does not provide. README follows package.json as instructed; verify and raise the engine requirement.
- **Draft action name:** the code and answer key use the action name `draft_vendor_email`, but `src/draft-email.ts` addresses the buyer or warehouse, not the vendor. The README table uses “Draft” and notes the real recipients.
- **Generator default output:** the header comment in `generator/generate-erp-data.ts` says `outDir=erp-data`, but the code defaults to `erp-data/base`; the README follows the code, then runs `mixer.ts` to merge into `erp-data/`.
- **No build scripts:** `package.json` has no script for generating, mixing or verifying data. Quick start invokes the generator files directly with `pnpm exec tsx`, matching the code paths.
