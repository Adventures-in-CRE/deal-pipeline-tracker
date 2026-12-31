# Tester 1: head of acquisitions

You run acquisitions for a small firm that buys multi-tenant small bay industrial property. You are busy, you know real estate, and you do not know software. Use the internal browser (`mcp__Claude_Browser__*`) at desktop size, then repeat parts 1 and 2 at phone size. Prefix: `TEST-HA`. Read the shared rules in `README.md` first. Do **not** open `tests/fixtures/monday.md`.

## 1. Deal Status, two minutes
Open `http://localhost:4000` and start on Deal Status. Note the time. From the first page, write down: what is new, what is stuck, what needs your decision, and which one you would open first. Note the time again. Do not explore first; first impressions are the test. Say whether you would trust the page, and why.

## 2. Decide *(pass 1)*
- Review the LOI request on `TEST-HA Garnet Park`. Check that Deal Status shows who asked for each request and when. Before deciding, say whether you can see the price, cap rate, each buy-box result (Meets criteria, Needs information or Outside criteria), anything unconfirmed, who asked, when and why. Beside the approve button, check the deal name and price are repeated, so you know exactly what you are approving. Approve it, activating the control twice in quick succession as an impatient person would. Check stage and history.
- Decline the request on `TEST-HA Jasper Flex` in one tap, **without** a note. A note is optional, so this must work. Check the deal did not move, and that the result tells you how to reverse the decision if you change your mind. Go back in the browser and try to approve it.
- Decline the request on `TEST-HA Laurel Court` **with** the reason "TEST: rent roll not received". Check the reason is saved, shown on the deal and in history, and that the deal did not move. **Round 1 missed this step; it must be done.**
- Try to approve `TEST-HA Heron Row`, whose price changed after the request. Are you told why you cannot, and what to do next?

## 3. Settle a duplicate *(pass 1)*
Open Cedar Bend Industrial. **Before settling**, the deal must still show its own $8,700,000 and 6.6% as current, with the new figures only as proposed. Are both records side by side with the differences plain ($8,700,000 and 6.6% against $8,450,000 and 6.8%)? Settle it as the same property, taking the new price. Check no figure changed that you did not choose, and that history says who decided.

## 4. Missing facts
Open Palmetto Trade Center, Old Mill Business Center and Lakeland Commerce Bays. Can you tell what is missing or in conflict, and what each source said? Settle Old Mill's size as 53,600 SF. Does the buy box update? Is the 58,000 SF figure still in the history?

## 5. Try to go wrong
Move a deal straight to LOI yourself and check you are recorded as approver. Pass a deal out of Screening, to check Passed is open from any stage. Refresh in the middle of an approval. Leave a required field empty. Use the keyboard only to approve one request.
