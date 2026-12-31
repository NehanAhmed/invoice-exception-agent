# Invoice Exception Workflow (rules-based, v1)

## Problem statement

An imaginary company receives over 1,000 vendor invoices a day (assumed volume). Each is checked against the purchase order (PO) and goods receipt. Invoices that fail are "exceptions". An accounts payable (AP) clerk has to find the cause, work out who can fix it and contact them. This takes hours of work and waiting.

## Given

Invoices, POs, goods receipts, vendor records, processed invoices and a tolerance policy (all synthetic).

## Unknown

The cause of each exception, the owner, the safe next action and, where allowed, a draft email.

## Conditions

Never pays, never edits amounts, never changes bank details, nothing is sent without approval.

## Solution

A diagnoser written in plain code, with no LLM. It checks each invoice, records every fault found, picks an owner by severity and chooses one action:

- **No action:** the invoice is clean.
- **Draft email:** missing PO, price variance, over-billed quantity or missing goods receipt. A template drafts an email to the buyer or warehouse, not the vendor. A person approves or rejects it from the CLI. Sending is mocked.
- **Escalate:** bank change, duplicate, vendor name or tax mismatch, or an ambiguous case. No email is drafted.

Drafts and their status are stored in SQLite.

## Limits

- It reads business data only. It writes its own diagnosis file and draft database.
- Only price increases above 2% are flagged. Lower prices pass.
- Duplicate and prior-billing checks compare against processed invoices only, not other invoices in the same batch.
- One currency only.
- Tested on synthetic data only.

## Not built

A review queue for escalated invoices (they appear only in the diagnosis output file), real email, reply tracking, rechecking after a fix, vendor follow-up, user identity checks and any LLM step.

## Expected result

Less manual work in diagnosing exceptions and writing the first email. Time saved has not been measured.