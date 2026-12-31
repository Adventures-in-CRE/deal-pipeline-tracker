# Deal Status answers (the spec's "Monday page")

For scoring only. Do not show this to the tester.

Rules: "new" is received in the last 7 days. "Stuck" is 14 or more Eastern days without a stage change; a deal still in New counts from its Date Received.

## Samples as loaded, opened Monday, January 4, 2027

| Question | Answer |
|---|---|
| New | Nothing. The latest arrival is Lakeland Commerce Bays, December 18 |
| Stuck | All 13 deals, from 34 days (Cedar Bend Business Park) down to 17 (Lakeland Commerce Bays) |
| Needs a decision | One: is Cedar Bend Industrial the same property as Cedar Bend Business Park? |
| Coming up | Lakeland offers due January 29 |

On any other day, days stuck = that day minus Date Received. Before January 1, Lakeland is not yet stuck.

## Busier week

Add on the day of the test (D):

| Deal | Setup | Expected |
|---|---|---|
| TEST-HA Birch Yard | Received D minus 2 | New |
| TEST-HA Cobalt Bays | Received D minus 7 | New |
| TEST-HA Dover Flex | Received D minus 8 | Neither |
| TEST-HA Elm Works | Received D minus 13 | Neither |
| TEST-HA Fern Court | Received D minus 14 | Stuck |
| TEST-HA Garnet Park | In Underwriting, moved today, LOI requested by the agent | Decision |
| TEST-HA Heron Row | LOI requested, then its price changed | Not ready to approve; shown as out of date |
| TEST-HA Iris Bays | Moved to Passed | In neither list |

Score one point for each question answered correctly within two minutes: new, stuck, decisions, what to open first. All four are needed to pass.
