## PROBLEM STATEMENT:

A Company receives over 1000 invoices a day from vendor's. They are checked against the PO and goods invoices and then the faulty receipt's are classified as the "exception". Those are put in a queue from which they are assigned to a person or a clerk that finds the cause of why it failed and then checks what to do to fix it and then reach the vendor for fixing it. This takes a huge load of time and many hours wasted in waiting for a reply from the vendor. 

## GIVEN: 

Company's PO and invoice details and vendor record and tolerance policy.

## UNKNOWN: 

The cause of the exception and safe next action for it and a draft message.

## CONDITIONS:

never pays, never edits amounts, never changes bank details, nothing sent without approval.

## THE SOLUTION TO CREATE: 

A AI Agent that automatically checks the exceptions invoices and check them against the real values and finds the cause of why it failed. Search the problem and then propose a solution and do what is necesary and is in limit of the agent. If it passess the agents limit then agent should assign it to a person capable. 

## THE END RESULT TO BE EXPECTED:

A Working agent that removes the unnecessary wasted hours and reduces the manual workloads and automate the workflow.

## AGENT LIMITS:

An Agent can only retrieve info for the reveiew of the receipt. It cannot write or modify anything. It's limit in the generating of the solution for the invoice is that it cannot generate a solution for a fraud case or it cannot generate a solution to a big task that is like require a large effort or it is some heavy stuff that needs to be dealt with by human efforts. These things are defined in the policy.