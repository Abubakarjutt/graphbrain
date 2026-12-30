# Stage 2a proofs

What was tested before building, and what came out. Plan: [stage 2a](../plans/2026-12-26-stage-2a-projects.md), Tasks 1 to 19.

## Proof 1: co-edited rich text (2026-12-26)

**Result: failed.** (Followed up in proof 1b below.) Everybody always ends with the same document. But when one person changes the structure of a block (indents a list item, makes a paragraph a list or a heading, splits or joins paragraphs) while another edits the same block, text can be lost or doubled. The task's rule is to stop here, and the design needs a decision.

Compaction and refusal work as designed. So do typing, deletions inside a paragraph, formatting and ticking checkboxes.

### How it was run

Code: `spikes/coedit/` (`npm install`, then `npm run memory` and `npm run stack`). Node 26, Yjs 13.6.33, Tiptap 3.35.3 with StarterKit, TaskList, TaskItem and Collaboration (`@tiptap/y-tiptap` 3.0.7), jsdom 30.0.1. The old app has Tiptap 3.29.2, which was not tested.

- **In memory:** each person has an editor on a `Y.Doc` of their own. Their updates are merged every 500 ms into one base64 row. All edit without seeing each other. Then the rows are exchanged: between the editors that are still open, into each person's reopened document in every order, and into a new, empty document in every order, the first text included. (With three people there are seven rows; for the new document the last one stayed last.) 2,528 orders in all.
- **Through PowerSync:** two accounts of one company, each with a PowerSync client and database file of its own, on the test stack, with a temporary table and stream.
- Every word in the test texts is unique, so a word that is missing, there twice or still there after its deletion is caught. Four runs in memory and three through PowerSync gave the same passes and failures. One more PowerSync run stopped before its first case, most likely because copying the test stack's tables for the new stream took longer than the two minutes the script then waited. It now waits five.

### Editing at the same time

In every case and every order the documents were identical. "Fails" means that the text in them is wrong.

| A does | B does, unseen | Result |
|---|---|---|
| deletes "bravo charlie delta" | deletes "charlie delta echo" | passes |
| deletes a word | deletes the same word | passes |
| deletes a range | types inside it | passes, B's word stays |
| deletes from one paragraph into the next | the same, overlapping | **fails**: a word B deleted is back, another is there twice |
| makes a range bold | types inside it | passes, the new word is bold |
| bold | italic, overlapping | passes |
| bold and a link | deletes part of both | passes, see "Also seen" |
| adds a list item | adds one at the same place | passes, both are there |
| indents a list item | types in it | **fails**: B's text is lost |
| indents a list item | indents the same one | **fails**: the item is there twice |
| makes a paragraph a list | types in it | kept, but B's word lands in a paragraph of its own below the list |
| makes a paragraph a list | the same | **fails**: the paragraph is there twice |
| makes a list a checklist | types in it | **fails**: B's text is lost |
| ticks a box | ticks another, or the same one | passes |
| ticks a box | types in that item | passes |
| ticks a box | deletes that item | passes, the item is gone |
| splits a paragraph (Enter) | types behind that point | kept, but B's word lands at the end of the first half |
| splits a paragraph | splits it elsewhere | **fails**: the end of the paragraph is there twice |
| joins a paragraph to the one before | types in it | **fails**: B's text is lost |
| makes a paragraph a heading | types in it | kept, but B's word lands in a paragraph of its own below |
| makes a paragraph a heading | the same | **fails**: the paragraph is there twice |

Three people, two cases, both pass: overlapping deletions with bold and typing; ticks, new items and typing in one checklist. Neither has a change of structure in a block that somebody else edits.

**Likely cause** (from how the library works; its code was not traced): Yjs cannot move a block or change its type. The Tiptap binding writes such a change as a deletion and a new copy. What another person typed goes into the deleted block, and two people making the same change make two copies.

Two of the failures (both make a list; indent against typing) were repeated through PowerSync with both people offline, with the same outcome. It should not need anybody to be offline: two edits that cross before they sync are the same thing to Yjs. That was not tried separately.

Lost text is still in the rows until they are compacted, and nobody is told that it is gone.

### Compaction

All pass. C holds three unsent rows, the last building on the first, while the rows on the server are merged with `Y.mergeUpdates`. Compared with the document that was never compacted, the result is the same when:

- all server rows are merged and C's rows arrive after, in any order
- only the oldest rows are merged
- the merged row is merged again with C's rows in it
- a row is missing from the merge and arrives later
- a device gets both the merged row and the old ones

The open editors, C's included, took the merged row without writing anything. Through PowerSync: 12 rows (1,872 characters) replaced by one (1,732) in one transaction while B was offline with unsent edits. B's edits then arrived, and nothing was lost or doubled.

### Refusal

- With B's rows dropped and B's document rebuilt from the server rows, B's text is gone, B equals A, and B's next edits arrive. Passes, also through PowerSync, where the refused rows leave B's local table by themselves.
- B's text can be read as plain text from the dropped rows applied to a copy of the server's document. The rows alone give an empty text: they need the document they build on.
- Until it is rebuilt, the open document still shows the refused text.
- **An extra case, not in the plan, fails:** if one row is refused and a later row from the same open document is accepted, the later text never appears for anybody. Yjs keeps it waiting for the refused row. So after a refusal, the rows of that document still queued on the device must be refused too, and it must be rebuilt before the next edit.

### Row sizes

Characters of base64 per row, for these short texts: a deletion inside a paragraph 16, a word 32 to 40, a tick 36, bold 72, a new list item 100, Enter 96 to 112, a paragraph made a list 148 to 152, a three-item list made a checklist 352.

1,000 keys of prose typed in real time at the end of a description, every 20th a backspace and every 100th Enter (920 characters left), measured in Postgres:

| | Rows | Yjs bytes | base64 characters | Longest row | Postgres row bytes |
|---|---|---|---|---|---|
| 5 keys a second | 334 | 13,343 | 18,464 | 92 | 53,024 |
| 10 keys a second | 171 | 11,734 | 15,908 | 120 | 33,456 |

Merged into one update: 9,823 bytes. A snapshot of the document (`encodeStateAsUpdate`): 2,195 bytes. "Row bytes" is `sum(pg_column_size(row))`; indexes, page overhead, PowerSync's own storage and the local copies are not in it. The row count changes a little from run to run.

`Y.mergeUpdates` therefore saves the overhead of rows, but little of the data. Loading the rows into a `Y.Doc` and storing its snapshot would be about a quarter of that size. Whether that is as safe with late edits was tested in proof 1b.

### Also seen

- An editor can write to the document only because it received something. After "bold and a link across a deletion", some editors that only looked wrote a clean-up update. In the app, somebody without the right to edit must not send such rows, or they will be refused.

### Not tested

- Real browsers, real key events, phones' or other input methods, copy and paste, drag and drop, undo.
- Through PowerSync: more than two accounts, and the web and Electron clients (this was the Node client). "Offline" was a disconnected client, not a stopped server.
- The real write API and permissions. Rows were inserted as the signed-in user under a row-level security policy made for the test, and the refusal was made up in the upload.
- Compaction running at the same moment as an upload, and long descriptions.
- Any way around the failures (see proof 1b).

## Proof 1b: flat lines and recoverable history (2026-12-26)

After proof 1 the decision was to keep live co-editing, add version history, and test a flatter document.

- **Flat lines, as asked: improved, but still fails.** Indenting, lists, checklists and headings no longer lose or double anything. Splitting a line, joining two and deleting across two lines still do.
- **The same lines kept as one text: passes** every case of proof 1, those three included. This goes beyond what was asked, and needs a binding of our own instead of Tiptap's.
- **History: passes** on every layout. Every word typed was found again in all cases, and in the random runs on flat and on one text, also when its author was offline and the description was compacted meanwhile. Lost words can be detected automatically.

Code: `spikes/coedit/`, `npm run memory`, `npm run history` and `./stack.sh history`. Results: `results/memory.json`, `history.json` and `stack-history.json`. Same versions as proof 1. `results/stack.json` is from proof 1.

### The layouts

- **Nested:** proof 1's, as Tiptap comes.
- **Flat:** a list of one node type, `line`, with `kind` (text, heading, bullet, number, check), `indent` and `checked`. It uses Tiptap's binding (`@tiptap/y-tiptap` 3.0.7). That binding does change attributes in place: `updateYFragment` calls `setAttribute` on the existing element when the node type is the same, and makes a new element only when it differs. The attributes must never be null, or it writes them again on every change.
- **One text:** the editor is the same as in flat, but in Yjs the description is one `Y.Text`, and a line ends in a newline character that carries its attributes. Enter inserts one character, joining deletes one, and no text is copied. The binding is a prototype of about 110 lines in `src/client.mjs`.

### The cases of proof 1

"Moved" means nothing is lost, but the typed word is not in the line it was typed in. Every order of rows gave the same document, on every layout.

| Case | Nested | Flat | One text |
|---|---|---|---|
| Overlapping deletions in a paragraph | passes | passes | passes |
| The same deletion twice | passes | passes | passes |
| Typing inside a range somebody deletes | passes | passes | passes |
| Overlapping deletions across two paragraphs | **doubled** | **doubled** | passes |
| Bold across a word somebody inserts | passes | passes | passes |
| Overlapping bold and italic | passes | passes | passes |
| Bold and a link across a deletion | passes | passes | passes |
| Both add an item at the same place | passes | passes | passes |
| Indent, against typing | **lost** | passes | passes |
| Both indent the same item | **doubled** | passes | passes |
| Paragraph to list, against typing | moved | passes | passes |
| Both make the same paragraph a list | **doubled** | passes | passes |
| List to checklist, against typing | **lost** | passes | passes |
| Ticks: different boxes, the same box, against typing, against deleting the item (four cases) | pass | pass | pass |
| Split, against typing behind it | moved | moved | passes |
| Both split the same paragraph | **doubled** | **doubled** | passes |
| Join, against typing in the second line | **lost** | **lost** | passes |
| Paragraph to heading, against typing | moved | passes | passes |
| Both make the same paragraph a heading | **doubled** | passes | passes |
| Three people, two cases | pass | pass | pass |
| **Lost or doubled, of 24** | **8** | **3** | **0** |
| Moved | 3 | 1 | 0 |

New cases:

| Case | Nested | Flat | One text |
|---|---|---|---|
| Typing before the point where somebody splits | passes | passes | passes |
| Enter at the end, or at the start, of a line somebody types in | pass | pass | pass |
| Typing in the first line of a join | passes | passes | passes |
| Typing in a line somebody moves up | moved | moved | passes, by luck: the word stays in the line but at its start |
| Both move the same line up | **doubled** | **doubled** | **doubled** |
| Both type in the same empty line, or in a new description | pass | pass | pass |

Moving a line is a deletion and a new copy on all three, so dragging lines is not safe on any of them.

**Attributes of one line** (flat and one text, the same outcome): two people changing different ones, such as indent and checklist, both get their change. For the same one, such as heading against list, one of the two wins and everybody sees the same.

**Another way to split, on flat lines:** no editor command helps, because the binding never sees the command. It compares the document before and after. Tried: an empty line first and then the text (same failures), and writing to Yjs directly so that the text behind the cursor stays in its element (then typing before the point is moved instead, and two splits still double). One of the two halves always has to be copied. Enter at the end or start of a line copies nothing and is safe.

### Random edits

Three people make 60 random edits (typing, deleting a word, Enter, join, indent, kind, bold), with random syncing and compaction. 500 runs on flat and on one text, for each of three ways of compacting. The mix has far more splits and joins than real use, so the numbers compare layouts and are not an expected rate.

| | Runs | Words lost | Doubled | Came back | Lost and not noticed |
|---|---|---|---|---|---|
| Flat | 493, and 7 ended in an exception | 912 | 1,809 | 1,118 | 0 |
| One text | 500 | 0 | 0 | 0 | 0 |

The runs are the same for each of the three ways of compacting, and so are these counts.

"Came back" is a word somebody deleted that is still there. "Not noticed" is explained under History. In the flat runs with an exception, `@tiptap/y-tiptap` threw "Position … out of range" while restoring the cursor after receiving a row. Task 1b did not look for a way around it. Those runs were not counted further.

### History

**What to keep:** the deleted text. `Y.mergeUpdates` keeps it. So does loading the rows into a `Y.Doc` with `gc: false` and storing `encodeStateAsUpdate` of it, which is much smaller. A normal `Y.Doc` drops it, and history made from that misses words.

The way that was tested through PowerSync, for each compaction:

1. Take the server's history row and the rows that arrived since. Look for lost text in them, and set aside what is found.
2. Store them as the new history row, with deleted text. It stays on the server.
3. Give the devices one row without deleted text, and delete the rows it replaces.

**Finding lost text automatically works.** When somebody's edit replaces a line by a copy, their row names every character they deleted. Text they had not seen yet disappears without being named. So: a character that is not in the document, and that no row says was deleted, is lost. It found every lost word in the cases and in all random runs. It also comes with the line it was typed in: for the join, `zulu` in "golf hotel zulu india". In some flat runs it also reported a word of which another copy is still in the text. It has to run before compaction, because the compacted row no longer shows the difference.

It does not find doubled or moved text.

**What the author saw** can be rebuilt exactly from the history row and a Yjs snapshot taken when they wrote (`Y.encodeSnapshot`, then `Y.createDocFromSnapshot`). This was checked for every row in every case and random run. A snapshot is all that a version in a version history needs.

**Storage**, in base64 characters:

| | One session of 1,000 keys, 334 rows | All deleted and typed again, four times, about 1,674 rows |
|---|---|---|
| | nested / flat / one text | nested / flat / one text |
| All rows as they came | 18,464 / 19,264 / 29,008 | 94,512 / 98,196 / 147,432 |
| Merged with `Y.mergeUpdates` | 13,100 / 13,892 / 23,572 | 65,672 / 69,344 / 118,256 |
| History row, with deleted text | 2,928 / 3,724 / 5,780 | 10,396 / 14,072 / 21,052 |
| Row for devices, without | 2,876 / 3,672 / 5,728 | 3,880 / 4,692 / 8,992 |
| One version (last snapshot) | 176 / 176 / 176 | 184 / 188 / 192 |

**What compaction may delete, and when:**

- Rows can go as soon as they are in the history row. Nothing has to wait for people who are offline: their late rows gave the same document in every case, also on top of the row without deleted text.
- The row made for devices must never be merged back into history. If it comes first, its gaps replace the text there (tested).
- The rows must be loaded in one step (`Y.mergeUpdates`, then one `applyUpdate`). Loaded one by one, Yjs tidied up formatting in between, and in 3 of 1,200 random runs a word lost or changed its bold. In one step: none in 1,000.
- Rows carry their author, the merged row does not. Keep a list of which Yjs client id belongs to whom, with the time.
- After a retention period, the history row can be replaced by one without deleted text. What it had is then gone for good.

**Showing it to a person** (a proposal, nothing was built): the lost words with their line, author and time, in the task's history and to the author, with a copy button, as for refused changes. Older versions open read-only from their snapshot.

### Through PowerSync

Two accounts on the test stack, flat and one text, three cases each: join against typing, list and indent against typing, both split. B was offline with unsent edits while A edited and the server compacted. Six of six behaved as in memory. On flat, the join lost B's word, and history found it with its line. This checks the history, so a doubled text on flat does not count as a failure there.

### Not tested

- The one-text binding is a prototype. Not tested: cursor and selection when somebody else's edit arrives, undo, composing input (accents, Chinese, emoji), paste, speed in long descriptions, code blocks, mentions. It compares whole texts, so two edits in distant places in one step count as one replaced range.
- Its rows are larger than the others', because each newline carries attributes.
- Code blocks as a kind of line, on either layout. The spec wants code.
- Moving or dragging lines in a way that is safe.
- History with refused rows in it, and with rows that wait for a missing one.
- Real browsers, and everything else listed under proof 1.

## Proof 1c: the one-text binding in real browsers (2026-12-26)

The user chose one text with our own binding, if it passes here. The fallback is flat lines with Tiptap's binding.

**Result: passes, except for one case of undo.** If two people delete the same text without seeing each other and both undo it, it comes back twice. That is how Yjs's undo works: it happens in plain Yjs without an editor, and on the fallback too. Nothing was lost in any test. Real input methods, real Safari and Electron were not tested and need a person (list below).

### How it was run

`spikes/coedit/`, `npm run browser`: Playwright 1.62, headless Chromium 151 and WebKit 26.5, on a Mac. Each person has a page of their own, with real key presses and clicks. The test carries the rows between pages, also in the middle of what somebody is doing. After every test all copies must be the same, and in each page the editor, Yjs and the text shown must agree. Results: `results/browser.json`. 200 checks pass and 6 fail: three, in both browsers, all of them the undo case.

### The questions

| | Chromium | WebKit | What was tried |
|---|---|---|---|
| 1. Cursor and selection | pass | pass | 31 cases: remote typing, Enter, joins, deletions and lists before, in, at and behind the cursor or a selection (also backwards); a mouse selection under way; both typing at once; scrolling |
| 2. Undo and redo | **1 case fails** | **1 case fails** | 17 tests: only one's own edits are undone, after remote edits in the same word, line or list; the selection comes back. Two tests, both of the case above, fail |
| 3. Composing input | pass | **not shown** | Chromium's own composition interface: Chinese, Japanese and a dead key against six kinds of remote change, cancelling, over a selection, the accent menu, emoji. WebKit has no such interface; there only made-up events and emoji were tried, and pass |
| 4. Paste | pass | pass | plain and several lines, a web page, Google Docs, GitHub and Tiptap markup, a table, an unsafe link, copying within the editor, both pasting at once |
| 5. Code as a kind of line | pass | pass | Enter keeps the indent, Tab, paste as plain text, concurrent edits, no bold or links in code |
| 6. Formatting and line edges | pass | pass | bold, italic, links, lists, clicking a checkbox, Enter, Backspace, Delete, Tab, a row from a newer app |
| 7. Random edits, no undo | pass | pass | 100 runs, 6,000 edits each: nothing lost, doubled or back |
| 7. Random edits with undo and redo | **fails** | **fails** | 100 runs each: nothing lost. In 9 and 12 runs, 27 and 23 characters were there twice, all brought back by two people |
| 8. Speed | pass | pass | below |

Paste used made-up paste events with the markup written by hand after those sources, not the system clipboard, so that the user's clipboard was left alone.

### Proof 1 and history again

- **Proof 1's cases: 24 of 24 pass** with the final binding, and so do 15 of the 17 newer ones. The two that fail are about moving a line: typing in a line somebody moves (the word stays behind; it passed by luck in proof 1b) and both moving the same line (doubled). Dragging lines is still not safe.
- **History: passes.** 41 cases and 500 random runs for each of three ways of compacting: nothing lost, everything typed is found, and what each person saw can be rebuilt.
- **Through PowerSync: 6 of 6** history cases on the test stack, three on each layout.

### What had to change

- **A line's end is a small `Y.Map` in the text, no longer a newline with attributes.** The prototype had a fault that proof 1b had no case for: one person ticks an item while another adds one behind it, and the new item is ticked too. Headings did the same. In Yjs, formatting also takes what is inserted right behind it. With a map this cannot happen.
- **Enter at the end of a line** adds the new end behind the old one, so a tick or heading made meanwhile stays with its line.
- **Remote changes wait while somebody composes,** and so do that person's own rows. Without the wait, 12 of 18 composing cases go wrong in Chromium ("nih你好" instead of "你好"). They arrive about 60 ms after the composition ends.
- Edits are written step by step and remote ones applied from Yjs's delta. The prototype compared whole texts.
- Half an emoji is never written: Yjs would break it.

Row sizes, as in proof 1b, for 1,000 keys: rows 23,180 characters (prototype 29,008), history row 3,188 (5,780), row for devices 3,132 (5,728). After rewriting four times: 117,780, 9,456 and 4,336.

### Speed

Headless, on this Mac, in milliseconds, 95% of 100 are faster than this:

| | Chromium, 1,000 lines | Chromium, 5,000 | WebKit, 1,000 | WebKit, 5,000 |
|---|---|---|---|---|
| Key to the next frame | 9.8 | 9.4 | 20 | 18 |
| of that, the binding | 0.2 | 0.2 | 1 | 1 |
| A remote letter, with layout | 0.5 | 1.8 | 1 | 4 |
| Opening (once) | 14 | 39 | 8 | 21 |
| Pasting 1,000 lines (once) | 47 | 53 | 47 | 87 |
| Making every line a list (once) | 358 | 2,783 | 484 | 3,818 |

WebKit rounds its clock to 1 ms. Opening and making a list were measured with the 1,000 pasted lines added. Making thousands of lines a list in one go is slow, because each line is a step of its own.

### Size, and what is missing

`src/binding.mjs` has 388 lines and `src/lines.mjs` (the line, its keys, checkbox and paste) 237. In TypeScript, with what is missing, expect 800 to 1,000 lines plus tests. We would maintain this ourselves.

Missing:

- **Mentions.** The spec has them in descriptions. They need a node inside a line, which the binding does not know yet: it assumes that a line holds only text.
- Other people's cursors, if wanted.
- List numbers, and code lines drawn as one block (styling; numbers need counting).
- Heading levels: there is one, and pasted ones become it.
- "- " or "1. " at the start of a line making a list, and a toolbar.
- Copying out as real lists. Other apps get paragraphs. Word's lists come in as text.
- Moving lines safely.
- A limit on how long remote changes wait. Some Android keyboards compose all the time.
- Splitting an item in the middle while somebody ticks it: the tick goes to the second half.
- The undo case above. The history does not find doubled text.

The app must send everything through `binding.receive`, and not send rows while `binding.waiting`. As in proof 1, a reader's editor can write a clean-up row after receiving; one without the right to edit must not send it.

### What a person has to try

A headless browser cannot show these. Two windows on one description, one of them typing all the time:

- macOS in Safari, Chrome and the Electron app: Chinese and Japanese input with the candidate window, holding "e" for accents, dead keys, dictation, the emoji picker, autocorrect, spelling suggestions and text replacement.
- The menu's Undo in Electron and Safari. (The event was only simulated.)
- Real copy and paste from Google Docs, Word, Notion, a web page and VS Code, and dragging selected text.
- iPhone and Android keyboards, if descriptions are to be edited there.
- VoiceOver.

## Proof 2: sync scale and on-demand projects (2026-12-26)

**Result: passed.** 300 people, 200 projects and 20,000 tasks stay far below PowerSync's limits, and nobody received a project they may not read.

### How it was run

Code: `spikes/scale/` (`./stack.sh`, nothing to install; take the test stack's lock first). PowerSync service 1.32.4, `@powersync/node` 1.4.1, Node 26. Temporary `spike_*` tables and streams on the test stack, removed afterwards. Each project has 100 tasks and about 11 members. Each task has a description row of 900 characters, 2 comments and 4 history events, 3 of them synced.

Three complete runs. The numbers are from the last one, the others were close. In the first two, the two cases where somebody without access asks for a project stopped on an error of the test before they finished, so the last run alone proves them: see "Waiting right after subscribing". The last run passed all 16 cases.

### Size

PowerSync refuses a user above 1,000 buckets or 1,000 parameter query results, counted over all streams together. The app's own streams are included below.

| Who | Buckets | Parameter results | First sync | Rows | Database file |
|---|---|---|---|---|---|
| Member of 50 projects (5,000 tasks) | 102 | 153 | 1.3 s, then 0.8 s three times | 36,155 | 58 MB |
| Admin in no project | 5 | 6 | 0.3 s | 3,056 | 4 MB |
| Member of all 200 projects (20,000 tasks) | 402 | 603 | 5 to 7 s | 143,555 | 231 MB |

- First sync is from connecting until everything is in the local database. Servers and client were on one fast Mac, in Node: no browser, slow network or slow computer was tested.
- **The limit is about 330 unarchived projects for one person**, over all their companies. This is calculated, not tested: each costs 2 buckets and 3 parameter results (one in the project list, two in the join with `archived_at`). An archived one should cost 2 results. The number of tasks and people does not matter for the limits.

### Access

| Case | Result |
|---|---|
| Admin, in no project, asks for one | receives exactly that project, in under 50 ms |
| Colleague not in the project, and another company's admin, ask for it, or for the history of one of its tasks | nothing, also after a change in the project |
| The same with made-up parameters: none, null, empty, `%`, a list, an object, quotes, capitals, an extra `user_id` | nothing, no error in the service's log |
| Admin asks for the history of one task | all 4 events, also the one that no longer syncs by itself |
| Unsubscribed with a TTL of 7 days | stays after a restart, offline and online, still receives changes, and is set to expire 7 days after unsubscribing; reconnecting does not extend it |
| Unsubscribed with a TTL of 2 seconds | gone after reconnecting |
| Project archived | its content leaves the member's device, the project stays in the list with `archived_at`; restoring brings the content back |
| Member opens the archived project on demand, then is removed from it | received, then gone |
| Member removed from a project, then added again | gone, then back |
| Admin becomes a member while a project is kept by its TTL | list and project gone |
| Membership deactivated | everything gone |
| Guest in two projects | those two, and only the people in them |

### The streams that work

[`spikes/scale/stream.yaml`](../../../spikes/scale/stream.yaml) is complete. Task 6 can take it over, without the `spike_` prefix and with all tables and columns. The forms that matter:

```yaml
  project: # auto_subscribe: true
    with:
      my_projects: |
        SELECT p.id FROM memberships me
          JOIN project_members mine ON mine.membership_id = me.id
          JOIN projects p ON p.id = mine.project_id
        WHERE me.user_id = auth.user_id() AND me.status = 'active' AND p.archived_at IS NULL
    queries: # every table with project_id IN my_projects: one bucket per project
      - SELECT ... FROM tasks WHERE project_id IN my_projects

  project_open: # auto_subscribe: false
    with:
      as_member: |
        SELECT mine.project_id FROM memberships me
          JOIN project_members mine ON mine.membership_id = me.id
        WHERE me.user_id = auth.user_id() AND me.status = 'active'
          AND mine.project_id = subscription.parameter('project_id')
      as_admin: |
        SELECT p.id FROM memberships me
          JOIN projects p ON p.org_id = me.org_id
        WHERE me.user_id = auth.user_id() AND me.status = 'active' AND me.role = 'admin'
          AND p.id = subscription.parameter('project_id')
    queries:
      - SELECT ... FROM tasks WHERE project_id IN as_member OR project_id IN as_admin
      - SELECT ... FROM task_events WHERE (project_id IN as_member OR project_id IN as_admin) AND synced = true
```

`task_history(task_id)` has the same shape, through `tasks`. `project_list` uses `my_projects` without the archive condition, and `org_id IN admin_orgs`, which is one bucket per company. The people of a guest come from `project_people AS memberships`, as for departments.

The parameter is only ever compared inside a query that starts from the signed-in user's active membership. The comment at the top of `sync-streams.yaml`, that no stream uses client values, has to say this instead.

### For the client (Task 13)

- **No access looks like an empty project.** For somebody without access `waitForFirstSync` resolves and there are no rows. The app has to look for the project in the list to tell the two apart.
- **Waiting right after subscribing.** A new subscription makes the SDK reconnect. A `requestCheckpoint` or `waitForSync` during that moment fails ("Closing sync stream network requests before retry", "No iteration is active"). One retry was always enough. `waitForFirstSync` of the subscription itself did not fail.
- **An expired project stays until the next connection.** Two seconds after its TTL had ended it was still on a connected device; reconnecting removed it.
- Keep the subscription object while the project is open: the SDK warns that a dropped one has leaked.
- A member who opens an unarchived project on demand would get it a second time. Only subscribe when the project is archived or not one's own.

### Not tested

- Labels, attachments, notifications and project colours: not in the spike's tables.
- Row-level security, and writes from the device.
- Many devices at the same time, the SDK in browsers and Electron, and a real expiry after 7 days.
- Uneven projects, such as one with 10,000 tasks.
- A project created on the device before its membership is synced.

## Proof 2b: the board of 500 tasks opens in the client (2026-12-30)

**Result: passed.** A board of 500 tasks and My tasks open well under 200 ms in all three browsers, once the member's data has synced.

### How it was run

`apps/client/e2e/board-perf.spec.ts`, on the real client app (the `device.ts` fixture, not `fixtures.ts`), against the test stack. It seeds 50 projects — Website (`WEB`) plus 49 `Project n` — each with the usual four statuses, the manager and the member in all 50, and about 5,400 tasks: Website holds 500 tasks all assigned to the member, the other 49 hold 100 unassigned tasks each, spread a quarter per status. It signs in the member, waits for the first sync, then opens the Website board (waiting for its first `[data-card]`) and My tasks (waiting for its first `.group`) five times each, measuring `performance.now()` from the click to the first item.

### Result

| Browser | First sync | Board (median of 5) | My tasks (median of 5) |
|---|---|---|---|
| chromium | 12–16 s | 6 ms | 56 ms |
| webkit | 25.7 s | 12 ms | 160 ms |
| firefox | 11.3 s | 3 ms | 137 ms |

The spec asserts the first sync is under 30 s and each median is under 200 ms. The board re-opens are near zero because the board stays mounted between opens; the first open (124–430 ms) is the meaningful cost, and it is still under 200 ms on chromium and firefox. My tasks is slower on webkit (160 ms) but still under the line.

### What had to change

The measurement helper first polled with `requestAnimationFrame`. The board of 500 tasks blocks the frame loop long enough that rAF never fires, so the wait timed out before the board appeared — every "did not open" failure was this, not the board. Switching to a 16 ms `setTimeout` poll fixed it; one rAF is kept only for the final paint after the item is found.

### Not tested

- A slow network or slow computer: the servers and client were on one fast Mac, as in proof 2.
- The packaged-Mac journey (held for a human check).

## Proof 2c: the project journey through offline work (2026-12-30)

**Result: passed.** A manager makes a project, a member works on it with no network, and once both are online again they have the same board — in chromium, webkit, and firefox.

### How it was run

`apps/client/e2e/projectJourney.spec.ts`, on the real client app (the `device.ts` fixture), against the test stack, with two genuinely separate devices: Ann (manager) and Bob (member). Ann creates the project `Website` (`WEB`), adds Bob in Project settings, and writes the first task. Bob's device opens the project and sees it. Bob loses the network and adds a task anyway; Ann, still online, adds one of her own. Bob reconnects, and the two boards are compared exactly.

### What the journey checks

- **The project reaches the member.** After Ann creates it and adds Bob, the project appears in Bob's sidebar and his board shows the task Ann wrote.
- **Offline work counts.** Bob's badge goes to `Offline`, his quick-added task puts it at `Offline, 1 to upload`, and the task exists on his board while he is offline.
- **The boards agree after reconnect.** Both badges return to `Synced`, and every lane of Ann's board equals Bob's, lane for lane: `To do` holds `Plan`, `Offline note`, `Server note` in that order, and the other three lanes match too.

The exact-order comparison is deterministic even though the two offline/online tasks can collide on `position`: Bob's offline task and Ann's online task each compute a position against a lane missing the other's task, but lanes sort by `byPosition`, which tie-breaks by `id` (`apps/client/src/data/access.ts:39-40`), so both boards sort identically once synced.

### What had to change

- **Project settings navigates away.** `ProjectHead.tsx:181` sends "Project settings" to its own `/settings` route, which has no board and no "New task" button. One failed run was Ann stranded there; the spec now clicks the sidebar project link to return to the board.
- **The first task goes through the dialog.** An empty project renders no lanes, only the empty state with a "New task" button (`ProjectView.tsx:142-145`), so the spec uses the New task dialog. Its default status is the `not_started` one, and `createTask` falls back to the first status when no `statusId` arrives (`apps/client/src/data/tasks.ts:135`), so the task lands in `To do` without waiting for the status options.

### Result

| Browser | Time |
|---|---|
| chromium | 5.7 s, 11.5 s |
| webkit | 14.7 s, 15.9 s |
| firefox | 15.2 s |

The spec joined the firefox matrix (committed `8d915ff`); the case-sensitive `testMatch` in `playwright.config.ts` now includes `projectJourney`. The `CreateCompany` race (sign-in redirected to company creation before the company synced) did not recur in any run.

### Not tested

- The packaged-Mac journey (`apps/desktop/e2e/journey.spec.ts` covers it; packaged-app evidence stays a human check).
- A slow network: the devices were on one fast Mac, as in proof 2.

## Proof 3: system alerts (2026-12-26)

**Result: not closed. Nobody has seen an alert yet.** The packaged Mac app, with its anonymous (ad hoc) signature, gets as far as macOS asking "may this app send notifications?". Nobody answered, so macOS refused and showed nothing. Somebody has to press Allow once and look (steps below). Until then it is not known whether the Mac app can show one.

**Do not trust what the app or the browser reports.** While macOS was refusing (`authorizationStatus: Denied` in its log), Electron said `permission: granted`, the page got `onshow`, the main process got `show` and not `failed`, and `Notification.getHistory()` listed the alerts. The same happened in Chromium. So the app cannot know whether macOS shows its alerts, and a test can only check that they were asked for.

Code: `spikes/alerts/`. macOS 27.3.1, Electron 45.8.2, Playwright 1.62.0. The screen could not be captured; "shown" below comes from macOS's log (`usernoted`, `NotificationCenter`).

### Mac app

A build of its own (`node build.mjs`): the shipped `main.ts`, preload, `afterPack.mjs` and `electron-builder.yml`, with a one-button page instead of the client, another name and id (`com.graphbrain.alertsproof`), no `graphbrain://`, and the fuse that lets Playwright drive it. `apps/desktop` was not changed.

| Build | `Notification.permission` | Web alert | Main process alert |
|---|---|---|---|
| as shipped | denied | `error` | `show` |
| `notifications` added to `ALLOWED` | granted | `show` | `show` |

- **What appeared:** macOS's own question for the app, as an alert, at the first launch (from the log, not seen). macOS took it away 19 seconds later, when the app quit, with nobody having answered. The app was `Denied` from then on, and nothing it sent was presented.
- **The change Task 18 needs:** add `'notifications'` to `ALLOWED` in `apps/desktop/src/main.ts`. It covers both the request and the check.
- Electron's documentation says an app that is not code-signed gets `failed`. This one did not: macOS accepted its request and asked the person. The signature that `afterPack` and the fuses renew is enough for that. Whether it is enough to present the alert after Allow is the open question.
- A second web alert with the same `tag`, sent while refused, reported `close` and no `show`. Try tags again once alerts are allowed.

### Browsers (Playwright, new empty profiles)

| Engine | Without a grant | Permission granted by the test |
|---|---|---|
| Chromium 151, headless shell (Playwright's default headless) | says `denied`; `error` | the same: the grant does nothing |
| Chromium 151, full, headless and headed | asking is answered `denied`; `error` | `granted`, `show` (macOS was refusing: nothing on screen) |
| WebKit 26.5, headless and headed | asking is answered `denied`; `error` | the grant does nothing; `error` |
| Firefox 153 | **not tested: did not start** on this Mac, headless or headed | |

Browser tests of alerts need `channel: 'chromium'` (`npx playwright install chromium`, done here) and can check the call and `show`, no more.

### What a click does

Not tested. A test cannot click a macOS notification. The page records `onclick` and calls `window.focus()`. To find out: whether the click reaches the page, and whether the window comes to the front when it is behind another app, minimised or closed. The app may need the main process to show its window.

### To check by hand

Mac app (`cd spikes/alerts && npm run hand`, which builds and opens "GraphbrainAlertsProof"):

1. System Settings, Notifications, GraphbrainAlertsProof: turn on "Allow notifications". It is off now because the question went unanswered.
2. Press "Show an alert in 5 seconds" and switch to another app. **Does an alert appear?** If not, the gate fails.
3. Click it. Does the window come to the front, and does the page list `event: click`?
4. Repeat with the window minimised, and closed (the app still running).
5. `npm run clean`.

Also worth seeing: a first run where the question is answered at once (needs a new `appId` in `build.mjs`), and what the question looks like.

Chrome, Safari and Firefox (`npm run serve`, then http://127.0.0.1:55388/): "Ask for permission", then steps 2 and 3. Safari was not run at all, and Playwright's WebKit says nothing about it.

## Proof 1d: undo without doubled text (2026-12-27)

In proof 1c, text that two people deleted unseen and both undid came back twice. The user wants that fixed.

**Result: fixed.** Once all copies have synced, such text is there once. Nothing else that was tested got worse. Yjs's undo cannot do this, so the binding now has an undo of its own around it.

### How it works

Yjs cannot revive a deleted character. Its undo inserts a copy, and nothing says of what. Offline undos cannot see each other, so the merged document has to settle it:

- **Every undo also writes down what its copies stand for,** in a map `copies` in the same document: ids and a length, no text.
- **Of all copies of a character, the one that stands first in the text is kept.** Everybody works that out from the document alone, whatever order the rows arrive in, and drops the others from their own copy. Nobody writes anything for it, so it also holds for people who may only read.
- **A new copy goes right before the one kept until then.** So the characters stay in the right order when people deleted overlapping pieces, and a dropped copy never has to come back.
- Text that somebody else has already brought back is not copied again.

Rejected: marking text as deleted instead of deleting it, so that undo only removes the mark. In Yjs such a mark also covers what others type inside the range at that moment, so their text would be hidden. It would also keep all deleted text on every device.

### What was tested

| | Result |
|---|---|
| `npm run undos`, written cases | 192 of 192: the same word, overlapping, nested, across lines; two and three people; undo offline, after syncing and mixed; redo; bold, italic, links; line kinds, ticks, joins; after compaction; after opening again; others typing, ticking or deleting in between |
| `npm run undos`, random edits | 9,000 runs (3,000 each with two, three and four people), mostly deletions, undo and redo, with reloads and compaction: nothing doubled, lost, missing or in the wrong order, and new readers see the same |
| `npm run browser` | 206 of 206 in Chromium and WebKit, with both cases that failed in 1c. Random edits, 100 runs of each kind per browser: nothing lost, doubled or back. Speed as in 1c |
| Proof 1's cases | 24 of 24, and 15 of the 17 newer ones. The same two as before fail, both about moving a line |
| History | 41 cases and 3 × 500 random runs pass; through PowerSync 6 of 6 |

When a part of the fix is taken out, the tests fail. This was checked for seven parts.

Longer random runs than in 1c also found faults that had nothing to do with two undos. All are fixed:

- **People could see different words bold.** Yjs removes formatting that looks unneeded after a row arrives, and even while it reports what changed. It does that on one device only and tells nobody. Both are now off or avoided. Every place that loads rows must call `keepFormatting` first, the server too.
- **The editor could show other bold than the document has,** far from the change. It is now corrected whenever formatting changed.
- **One editor wrote because of somebody else's edit.** If a person had everything selected while somebody else emptied the description, Tiptap made the heading that was left plain text.

### What it costs

Characters in rows, for one word and for 1,000 lines deleted in one go and brought back:

| | One word | 1,000 lines |
|---|---|---|
| Row of the deletion | 16 | 5,124 |
| Row of the undo | 84 | 290,988 |
| of that, the new map | 56 | 103,568 |
| Undo / applying it elsewhere | 1 / 0 ms | 105 / 291 ms |

- **Yjs's undo already sends the text again.** The map adds about half to that when very much is brought back. It is never emptied: an undo can arrive late from a device that was offline.
- **The 90 days are not affected.** The map holds no text, so deleted text can still be dropped from history after 90 days. The map stays, and so do the ids.
- **The history check has to know the rule.** A dropped copy is in no list of deletions, so without it the check would report lost text. `lost()` knows it. The same goes for anything else that reads the rows, such as search or export: it has to apply the rule or read the compacted row, where the surplus copies are gone.
- **Code:** `src/copies.mjs` 233 lines, `src/binding.mjs` 497 (388 in 1c). It uses some of Yjs's internals, so a new Yjs version has to pass these tests first.

Line kinds, indents and ticks moved from the line's end into a map `kinds`, under the line's id. A line that comes back is then the same line, with what others did to it meanwhile. For 1,000 keys the rows are 27,088 characters (23,180 in 1c), the history row 3,688 and the row for devices 3,636.

### How undo behaves in special cases

- **A person's last deletion stands.** If A undoes and then redoes the deletion, the text can be gone although B undid too.
- **If somebody else has already brought the text back,** undoing the same deletion changes nothing, and the undo goes on to that person's step before it. There is then nothing to redo either. One test first expected a redo here; the expectation was changed, not the behaviour.
- Until the rows have arrived, each person sees only their own copy.

### Not tested

Everything in 1c's list for a person to try. Mentions: the binding still takes every object in the text for a line's end. An app version without this rule would show both copies.

## Proof 1e: @mentions in the one-text binding (2026-12-27)

**Result: passes.** A mention can be typed, picked, deleted, undone, copied and co-edited like a letter, also in the random runs of 1c and 1d. Bringing one back with undo tells nobody a second time. Real input methods, Safari, Electron, the system clipboard and screen readers were not tested, as in 1c.

### How it works

- **In Yjs** a mention is `{ m: membership id, n: name }`, one character in the text. A line's end is `{ l: id }`. Any other object, from a newer app, is shown as `[...]` and kept as it is.
- **In the editor** it is Tiptap's own mention node (`@tiptap/extension-mention` and `@tiptap/suggestion` 3.35.3, both new) with our list. Arrows, Enter, Tab and Escape work the list, and a name is found by any of its parts, without accents.
- `src/objects.mjs` (42 lines, no editor, so the server can use it) and `src/mentions.mjs` (121). `src/binding.mjs` grew from 497 to 513.

### What was tested

| | Result |
|---|---|
| `npm run browser` | 328 of 328 in Chromium and WebKit, 122 of them about mentions: the list, keys beside a mention, undo, somebody else's edits, composing (Chromium only), paste |
| Random edits in the browsers, now with mentions | 400 runs, 1,241 mentions picked: nothing lost, doubled or back |
| `npm run undos` | 290 of 290 cases, 98 of them new; 9,000 random runs with mentions, 0 failures |
| `npm run memory`, one text | 56 of 58: all 17 new mention cases. The same two as before fail, both about moving a line |
| `npm run history` | 58 cases and 3 × 500 random runs with mentions: nothing lost, and deleted mentions are found |
| `./stack.sh history` | 8 of 8 through PowerSync, two of them new. One uses the real `tasks` table and its trigger |

`memory` still ends with 27 failures in all: the other 25 are older cases on the two layouts that were not chosen, and one refusal case from proof 1. Speed is as in 1c. A row with a new mention has about 130 characters, its deletion 16, the undo of that 152.

Parts were taken out to see whether the tests notice. They did for 12 of 14, one of them only after a missing case was added. The other two made no difference to what happens; one was removed.

### Faults found on the way, all fixed

- **A mention of somebody who has left could turn into plain text,** and the line around it was written again as a copy. Typing over the end of the line before was enough, in both browsers. The editor then reads its own page again, and the check of who may be mentioned was applied there too. It now applies only to what is pasted. The app must not put that check into the editor's schema either.
- **The list opened when the cursor was only put behind an old "@",** and Enter then inserted a person. It now opens only because of what the person types.
- **Shift-Tab in a code line that begins with a mention** would have deleted it.

Three test expectations were wrong and were changed: a pasted name that is no mention keeps its bold; undoing a deletion that somebody already undid goes on to the step before (known from 1d); and in the random browser runs the name is no longer what is typed to find it, because two people can pick from the same "@".

### Who is mentioned, and telling them once

- `mentionsOf(text)`: everybody in the text now.
- `mentionsIn(row)`: everybody a single row brings in, without those it takes out again.
- **Proposed for the app:** when the server accepts a row, it adds `mentionsIn(row)` to `tasks.description_mentions`, in the same transaction, and never takes anybody out. The existing trigger then notifies exactly those who are new. The column so means "has been told", and needs no change to the database. The app sends no list of its own, so an old device cannot shorten it. The author of the row is the one who mentioned.
- Tested on the stack: two people deleted the same mention offline and both undid it. The person was told once.
- **The price:** each person is told once per description. Removing a mention and making a new one months later tells nobody. To change that, the column would have to hold single mentions instead of people. This needs a decision.
- The server must add only people on the project. Otherwise somebody who joins later counts as told.
- The compacted rows must not be read for this, only rows from people.

### Paste

Any web page can imitate a mention. What is pasted stays one only if its id belongs to somebody who may be mentioned here, and it then gets that person's real name. Everything else becomes the text it shows. So a page that knows a colleague's membership id can still make a real mention of them, under their real name.

### To know for the app

- The name is the one from when the mention was made. The app should show the current one by the id, and not trust `n`: a changed client can write any name there.
- No list in code lines. Pasting into code gives "@Ann" as text. A line that is made code keeps its mentions.
- `**@Ann**` typed does not become bold; the bold key works. (Tiptap ignores such patterns around objects.)
- If two people pick from the same "@an" at the same moment, both mentions are there. This follows from how it works and was not tested by itself.
- The list needs "@" at the start of a line or after a space.
- An app version from before mentions would take one for a line's end.
- A person has to try: VoiceOver with the list, composing a name in Safari, a click on a mention on a phone.

## Proof 12b: removing only text deleted over 90 days ago (2026-12-28)

One history row holds deletions of every age, and Yjs does not keep when something was deleted.

**Result: passes.** The snapshot of the newest version from over 90 days ago names what was deleted by then. That text is taken out of the history row and only its place stays, as Yjs does it for devices.

Yjs keeps text together that one person typed and others deleted at different times. It has to be split first (`Y.iterateDeletedStructs`), or text deleted yesterday goes along with its neighbour from last year.

Tested in `packages/description/src/description.test.ts`, 5,000 random runs (`RUNS=5000 SEED=1000`), three people with undo, bold, mentions and one of them mostly offline, removing several times in each run:

- Every character deleted by then is gone, and every other one is still there, compared by id with a history that was never cleaned.
- The current text, the row for devices and all later versions stay the same, with their formatting.
- Rows of somebody who was offline, on text that is removed by now, give what they would have given.

The time of a deletion is that of the version that first shows it, so usually up to an hour after it reached the server. The job runs daily.

## Acceptance: the stage 2a verification (2026-12-31)

**Result: the safe verification passed. The build and the spike deletion wait for a decision.**

### What ran

Every suite on branch `stage-2a-projects`, HEAD `3c3dfc9`:

| Suite | Result |
|---|---|
| client unit | 1122/1122 (50 files) |
| client typecheck | clean (app + worker tsconfigs) |
| server | 2379/2379 (earlier segment; no server change since) |
| editor e2e | 637/637 (earlier segment) |
| ui unit | 349/349 |
| ui typecheck | clean |
| ui browser | 32/32 (chromium + webkit, design-system harness, no backend) |
| domain | 207/207, typecheck clean |
| description | 49/49, typecheck clean |
| desktop unit | 77/77, typecheck clean |
| workspace lint | clean (`eslint.workspaces.config.mjs`, `--max-warnings 0`) |
| old app `npm test` | 653/653 (65 files) |

The old-app suite is safe to run: every `src/__tests__` test mocks Supabase via `vi.mock`, and none calls a real `createClient`. Everything ran only against the test stack (ports 553xx); the main local Supabase was never touched.

### What only a person can check

- **Task 3 alerts (proof 3, not closed).** The packaged Mac app, with its anonymous signature, gets as far as macOS asking "may this app send notifications?". Nobody has pressed Allow, so it is not known whether the Mac app can show one.
- **Task 17 panel hand-test** (~40 min; needs Docker and the test stack, and must not run while the browser tests run — they use the same ports).
- **The packaged-Mac journey.** `apps/desktop/e2e/journey.spec.ts` covers the Mac app in e2e; packaged-app evidence stays a human check.
- **Task 18** (inbox and alerts implementation) is blocked on the Task 3 hand-check.

### Waiting on a decision

- **`next build`** (the plan's acceptance line says "and build"): not run. The root `.env.local` points at the hosted Supabase tied to the user's real old-app data, so the build needs the user's explicit go-ahead first.
- **`spikes/` deletion**: not done. `spikes/alerts` is the Task 3 proof, and that hand-check is still open.

## Note: the content security policy for web hosting (2026-12-31)

The review of Task 12a left a note for T17 and T19: the web client has no content security policy in the repo (only the e2e server), and it must be added or documented for web hosting.

**Resolved by documentation.** The repo has no production web server for the client — hosting is external — so the policy cannot be added to the repo; it is a requirement on the host. It is documented in `docs/superpowers/notes/stage-1-proofs.md`, "Hosting the web app": the one-line header, the three server addresses that come from `VITE_SUPABASE_URL`, `VITE_API_URL` and `VITE_POWERSYNC_URL`, and the reason — the session tokens are in `localStorage`, where any script that runs on the page can read them.

The policy is served and tested. The e2e server (`apps/client/e2e/site.ts`) sends it with every response, so the browser tests run under it. `policy.spec.ts` checks that the editor asks the policy for nothing it does not allow, and that pasted emphasis which only a style attribute carries stays bold and italic.

The paste fix (`a490b60`) is written against the policy, and the hosting section now records it: pasted HTML is rebuilt from an allow-list in the parser's own document, the policy is the second layer, and the parser reads the raw `style` attribute for bold and italic because the policy empties `el.style`. A host must not add `'unsafe-inline'` to `script-src` or `style-src`.
