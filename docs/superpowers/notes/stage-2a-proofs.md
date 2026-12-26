# Stage 2a proofs

What was tested before building, and what came out. Plan: [stage 2a](../plans/2026-12-26-stage-2a-projects.md), Tasks 1 to 3.

## Proof 1: co-edited rich text (2026-12-26)

**Result: failed.** Everybody always ends with the same document. But when one person changes the structure of a block (indents a list item, makes a paragraph a list or a heading, splits or joins paragraphs) while another edits the same block, text can be lost or doubled. The task's rule is to stop here, and the design needs a decision.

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

`Y.mergeUpdates` therefore saves the overhead of rows, but little of the data. Loading the rows into a `Y.Doc` and storing its snapshot would be about a quarter of that size. Whether a snapshot is as safe with late edits was not tested.

### Also seen

- An editor can write to the document only because it received something. After "bold and a link across a deletion", some editors that only looked wrote a clean-up update. In the app, somebody without the right to edit must not send such rows, or they will be refused.

### Not tested

- Real browsers, real key events, phones' or other input methods, copy and paste, drag and drop, undo.
- Through PowerSync: more than two accounts, and the web and Electron clients (this was the Node client). "Offline" was a disconnected client, not a stopped server.
- The real write API and permissions. Rows were inserted as the signed-in user under a row-level security policy made for the test, and the refusal was made up in the upload.
- Compaction running at the same moment as an upload, and long descriptions.
- Any way around the failures.
