# Tester 3: two people at once

You play two colleagues with two tabs in the internal browser: `http://localhost:4000` (head of acquisitions) and `http://localhost:4002` (associate). Check each tab shows the right person before you start. Prefix: `TEST-2P`. Read the shared rules in `README.md` first.

All cases are in *(pass 1)* and again in pass 2. For each case, have both people looking at the deal **before** either person acts.

| # | First person | Second person | Expected |
|---|---|---|---|
| 1 | Approves the LOI request | Approves the same request | One approval, one move. The second is told who decided |
| 2 | Approves | Declines | First one wins; the second is told |
| 3 | Changes the price | Approves the request on screen | Refused, and shown the new price |
| 4 | Changes the price to 6,100,000 | Changes it to 6,200,000 | Neither value vanishes silently; history has both |
| 5 | Moves the deal to Screening | Moves it to Underwriting from the old screen | Second is told it already moved |
| 6 | Settles a duplicate as the same | Settles it as separate | One result; the second is told |
| 7 | Adds a new property | Adds the same property right after, from a form already filled in | Second is held, not saved |
| 8 | Renames the deal | Approves the request on screen | Refused |

After each case, open the deal's history and count the entries. Check Deal Status shows the result too. Report exact counts.

For every refusal, answer: does the message say what happened and what to do next? Is what the person typed still there?
