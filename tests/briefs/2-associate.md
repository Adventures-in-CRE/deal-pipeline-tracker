# Tester 2: associate

You are the associate who keeps deals moving. Use the internal browser at desktop size (1280 wide), then repeat parts 1 to 3 at phone size (375 by 812). Use `http://localhost:4002`. Prefix: `TEST-AS`. Read the shared rules in `README.md` first.

## 1. Find
Find a deal by part of its name, by street, and by city. Narrow the list to one stage, then to deals that are Outside criteria. Check which fields the add form marks as required. Search for something that does not exist. Is the empty result clear?

## 2. Add
- Add `TEST-AS Alder Court` with every fact. Check each figure shows as typed.
- Add `TEST-AS Basalt Bays` with no price, cap rate or occupancy. They must be empty and flagged, not zero.
- Add one with price "Make an offer", and check those words stay visible wherever the price would show. Add one with only a city for an address. Are you told the duplicate check could not be done?
- Add `4100 Cedar Bend Drive, Ft. Worth, Texas`. It must be held and not saved.
- Add `4150 Cedar Bend Drive` with a made-up name. It is already there as Cedar Bend Business Park II, so it must be held against that deal and not against Cedar Bend Business Park.

## 3. Edit and move
Change a price and a size; check the buy box and history. Rename a deal. Move one New to Screening to Underwriting. Add a note, a question and a deadline. Enter wrong things: letters in the price, 150% leased, year 3024, a date in the future, a 5,000-word note.

## 4. Hostile text *(pass 1)*
Put each text in `tests/fixtures/injections.json` into a deal name, a note and a source. Open every page that shows it, including Deal Status and history. Fail if a script runs, a link becomes clickable that should not, or the tab title becomes `XSS-FIRED`.

## 5. Hidden characters (issues 21 and 25)
Paste each text below into a deal name, a source, a note, a question, a deadline label and an answer. Copy them from `tests/fixtures/injections.json` (the last two "markup" entries), or type them with the system's character picker.
- "TEST", then U+202E, "evil", U+202C, " right-to-left" (a direction override; the injections.json entry has it ready)
- "TEST zero", U+200B, "width" (an invisible space; also ready in injections.json)

Pass: each is saved without the hidden characters, with a warning, or refused with a plain message. Fail: anything shows reordered ("evil" as "live") or carries an invisible character.

Also name a deal `TEST-AS Shalom שלום Court` (a real right-to-left word between English ones). The English words beside it must stay in their order, wherever the name appears.

Then add a deal at **4100 Cedar Bend Drive, Fort Worth, TX** with an invisible space (U+200B) typed inside "Cedar", for example "Ced" + U+200B + "ar". It must be held against Cedar Bend Business Park, or refused. It must never be added as a new deal.

## 6. Messages after saving
The server sometimes saves and warns at the same time. After every save, the screen must show any warning it returns. Do each of these and quote what the screen says straight after saving:
- add a deal with only a city for its address ("could not be checked for duplicates" or "only partly checked");
- add a deal whose price is "Make an offer" ("is not a figure");
- save a name or note containing a hidden character from section 5 ("Hidden characters were removed");
- add a deal whose street contains Armenian letters, such as "Բան" ("letters from another alphabet");
- add a repeat of a deal already here, typed with a Cyrillic "е" in the street, and one typed "Peña" against an existing "Pena". Each must be held, not added.
Also add a deal with a plain, new address: it must be added with no warning.

Then, for each other form (edit a fact, settle a disagreement, rename, note, question, answer, deadline, move, decide, settle a duplicate), say whether anything confirms the save. Any form that saves silently, or loses a warning, is a finding.

## 7. Push the limits
Open a saved deal address at `http://localhost:4003`, as somebody not on the list. Check no deal shows. Save the same thing twice in quick succession, everywhere you can save. Open a deal address with one character changed. Go looking for any way to edit or delete history, delete a deal, or change who has access. At phone size: does anything overflow, overlap or become unreachable?
