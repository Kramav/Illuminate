# What's left

Illuminate reads all four formats, applies the rules, runs the optional model pass, and writes
files that import. What remained was not new capability — it was the gap between "works on my deck"
and "I trust this with a semester of lectures."

The target is a **solid, trustworthy tool**: a repo you clone and rely on. Not an npm package, not a
feature expansion. Publishing, `CONTRIBUTING.md` and OCR are deliberately out of scope, listed at
the bottom so the decision is on the record rather than forgotten. New input formats were too, until
round four added one — HTML — on purpose.

**Twelve items shipped**, one in prototype ([13](#13-a-check-on-the-cards-against-their-own-source)).
The suite went 46 → 68 → 80 → 85 → 99 → 109 → 144.

- **Round one (1–5)** was the repo: a bug that silently broke the thing the project exists to do, no
  tests on the binary, no CI, a README a fresh clone couldn't follow.
- **Round two (6–8)** was the reading — the shapes real lecture material actually arrives in, which
  round one never tested. Two of the three were silent: content dropped with no card, no residue and
  no warning.
- **Round three (9–11)** is the model pass, the one part of the pipeline neither earlier round looked
  at. All three are shipped.
- **Round four (12)** was a fourth format, HTML, added on purpose and checked against a real page.
- **Round five (13, prototype)** checks the cards against their own source — free for the invented
  facts only a model can add, and an optional model review for cards that are true but unusable.
- **Round six** added study sheets beside the cards; **round seven** an optional desktop GUI.

Started at 46 tests passing, which is worth saying plainly: **a green suite is what every round of
findings has hidden behind.**

---

## 1. Two files that share a question produce a deck QuickMathPlus refuses

**The bug.** Card de-duplication happens once per document, inside `finalize` — [cards.js:173](src/cards.js#L173)
keeps one card per question, preferring the fullest answer. But [illuminate.js:97](illuminate.js#L97)
accumulates across files:

```js
for (const path of positionals) {
  const doc = await readFile(path);
  const { cards: found, residue } = extract(doc, { tag: values.tag });
  cards.push(...found);          // ← nothing dedupes across this boundary
```

So each file is internally clean and the combined deck is not. Reproduced end to end:

```
$ node illuminate.js lecture3.pptx lecture4.pptx --out combined.txt
wrote 6 cards to combined.txt

$ parseSet(combined.txt)
IMPORT REJECTED: row 4 repeats the front "Osmosis"
```

QuickMathPlus rejects rather than repairs — [`parseSet`](../QuickMathPlus/www/src/cards.js) throws on
`byFront.has(front)` — so this is not a warning or a dropped card. **The entire import fails.** Two
lectures that both define osmosis is not an exotic input; it is what a course looks like. The one
workflow the README advertises as the point of the project ("importable into Anki and
QuickMathPlus unchanged") is the workflow that breaks.

The same root cause reaches the model pass. [illuminate.js:109](illuminate.js#L109) calls
`withoutDuplicates(items, found)`, where `found` is *this document's* rule cards — so the model is
free to restate a card an earlier file already made.

**The fix: keep both cards, disambiguate the later front.**

Nothing is lost, which matters when the same term is genuinely taught twice with different emphasis.
Three constraints keep this from becoming the thing `cards.js` otherwise refuses to do — inventing
text that was never in the source:

- **Only on an actual collision.** A front that appears once is never touched. Disambiguation is a
  collision resolver, not a naming convention.
- **First occurrence stays exactly as written.** Only the second and later get a suffix. Running
  `illuminate lecture3.pptx` alone and running it as part of a batch produce a byte-identical card
  for lecture3 — the batch only affects the file that arrived later.
- **The id does not move.** `guid` is already `guid(doc.slug, front)` ([cards.js:56](src/cards.js#L56)),
  and the slug differs per file, so ids are *already* unique across a run. Keep deriving the id from
  the **original** front. The suffix is a display disambiguator; identity stays anchored to source +
  original question, so a learner's progress survives whether or not the other file was in the run.

```
eprje9   Osmosis                 the movement of water across a membrane   lecture3 slide-1
wtglzg   Osmosis (lecture4)      the movement of water across a membrane   lecture4 slide-1
```

The suffix is the source slug, which is already a tag on the card — so it names something the deck
already told you, rather than introducing a new vocabulary.

**Where it goes.** Shipped as `merge(decks)` in [cards.js](src/cards.js), called from
`illuminate.js` after the file loop — one step off the plan, which said to put the pass in
`illuminate.js` itself. The reasoning that moved it is [illuminate.js](illuminate.js)'s own header:
*"everything under src/ is pure, which is what will let a GUI call the same code later without any of
it moving."* Merging two decks is exactly what a GUI would need, and a pass living in the CLI could
not be reused. `extract`'s one-document contract is untouched either way, which was the actual
concern. Reported on stderr so the overlap is visible rather than silent.

**Tests.** Two files with an overlapping term → both cards present, first front untouched, ids
unchanged from the single-file run, and the output survives `parseSet`. That last assertion is the
one that would have caught this.

---

## 2. The CLI itself has no tests

Every test imports from `src/` directly. `illuminate.js` — argument parsing, the multi-file loop,
`--min`, `--out`, format selection — has **zero coverage**. That is not a coincidence about where
bug #1 lives: it is the only part of the codebase a test has never executed.

Add `test/cli.test.js` that spawns the real binary via `node:child_process` against a fixture
written to a temp directory, and asserts on exit code, stdout and the file on disk. `test/helpers.js`
already builds real `.pptx` bytes, so the fixture is a few lines.

Worth covering: a normal run writes the expected file; `--dry-run` writes nothing; `--format` picks
the right extension; a bad `--format` and a bad `--llm` exit non-zero with a useful message; the
multi-file case from #1; and `--min` refusing a deck.

---

## 3. Three CLI edges that fail quietly or badly

Small, but each one either lies or leaks.

**`--min` accepts nonsense and ignores it.** [illuminate.js:125](illuminate.js#L125) is
`Number(values.min)`, so `--min abc` is `NaN`, and `cards.length < NaN` is `false` — the guard the
user just asked for silently does not run:

```
$ node illuminate.js lecture3.pptx --min abc --dry-run
#separator:Tab                            ← wrote the deck anyway
```

Validate it as a non-negative integer and throw the way the `--format` and `--tag` guards already do.
Those two are good models: they name what was wrong and what was expected.

**Missing files leak a stack-trace error.** A typo'd input, or `--out` into a directory that does not
exist, surfaces raw Node:

```
illuminate: ENOENT: no such file or directory, open 'C:\...\nope.pptx'
```

The rest of the CLI speaks plainly (`cannot read .key files (known: .pptx, .docx, .pdf)`). Catch
`ENOENT`/`EACCES` at [illuminate.js:44](illuminate.js#L44) and at the write, and say
`no such file: nope.pptx` and `cannot write to nodir/ — the directory does not exist`.

**No `--version`.** `--help` exists; `--version` is an unknown-option error. One line reading the
version from `package.json`.

---

## 4. CI, so the suite actually runs

There is no `.github/workflows/`. The tests are good and nothing enforces them — including the
QuickMathPlus contract test, which is the most valuable one in the repo and also the one that
**skips itself** when the sibling repo is not checked out ([write.test.js](test/write.test.js)). On a
fresh clone it is invisible: it passes by not running.

A workflow on push and PR, running `npm ci && npm test` on Node 20, 22 and 24 (`package.json`
declares `>=20`; nothing has ever verified 20 specifically). Check out QuickMathPlus beside the repo
in a second step so the contract test actually executes — that is the assertion that catches a
format regression before it reaches a study session.

---

## 5. A fresh clone can't read PDFs, and the README doesn't say so

`pdfjs-dist` is a real dependency and the README's first code block is `node illuminate.js
lecture3.pptx`. Clone, follow the README, hand it a PDF, and it fails on a missing module. Verified:
before `npm install`, `pdf.test.js` dies with `ERR_MODULE_NOT_FOUND`.

Add the install step to the top of the README. `--check` already reports `PDF reading — ready` and
tells you to run `npm install` when it isn't, which is the right behaviour; the README simply never
sends anyone there.

**Also worth a line:** `npm install` under npm 11 strips `libc` fields from `package-lock.json` that
an older npm wrote — a 15-line phantom diff on a repo nobody changed. Either re-commit the lockfile
under current npm or note the npm version, so the next `git status` surprise is explained.

---

## Order

1 first — it is the only item that produces a wrong result rather than a rough edge, and it is
load-bearing for the QuickMathPlus pairing. 2 immediately after, because the CLI test is what proves
1 is fixed and is the standing guard against the next bug in the same blind spot. 3 and 5 are quick.
4 last, so CI turns green on a suite that already covers the thing that was broken.

## Explicitly not doing

Recorded so these stay decisions rather than oversights:

- **npm publishing.** `private: true` stays. Installed by cloning.
- **`CONTRIBUTING.md`, `CHANGELOG.md`, issue templates.** For a repo taking outside contributions.
- **OCR for scanned PDFs.** [pdf.js](src/pdf.js) already fails clearly and says OCR is not built,
  which is the honest answer. A dependency and an accuracy problem for later.
- **Bold detection in PDFs.** The `ponytail` note at [pdf.js:107](src/pdf.js#L107) — PDFs record bold
  as a differently-named embedded font, which is a guess where the other formats have a flag. The
  column-gap tab already covers the layout it would have helped with.
- **zip64, and `<p:sp>` nested in `<p:sp>`.** The other two `ponytail` notes. Both are documented
  limits with reasoning, both fail visibly rather than silently, and neither is reachable from a
  lecture deck.
- **New input formats.** `.pptx`, `.docx`, `.pdf` covers what lectures are distributed as.

## Done

All five, and the suite went from 46 tests to 68.

- [x] **Two files sharing a question import cleanly, with both cards intact.** `merge` in
  [cards.js](src/cards.js). The deck that reported `IMPORT REJECTED: row 4 repeats the front
  "Osmosis"` now imports as six cards, and the first file's ids are unchanged from converting it
  alone.
- [x] **`npm test` exercises the binary, not just the modules.** [test/cli.test.js](test/cli.test.js)
  spawns the real command — 14 tests, including the multi-file case and a second QuickMathPlus
  contract check on a file the CLI actually produced.
- [x] **`--min abc`, a missing file, and a missing output directory each fail with a sentence you can
  act on.** Plus `--version`, and `--min` validated before any file is read rather than after.
- [x] **CI runs the suite on every push** — [test.yml](.github/workflows/test.yml), Node 20 / 22 / 24,
  checking QuickMathPlus out beside the repo so the contract tests execute instead of skipping.
- [x] **A fresh clone can read a PDF by following the README.** Install step added, along with the
  multi-file behaviour and the npm-11 lockfile note.

Two things worth knowing that only surfaced in the building:

*(A second round followed — three more findings, below.)*

- **`--min -1` never reaches our guard.** `parseArgs` reads a bare leading dash as another option and
  rejects it first, with its own message pointing at `--min=-1`. That form is what the test uses.
- **`Number('')` is `0`**, so an empty `--min` would have read as "no minimum" — the same class of
  quiet coercion as the `NaN` bug it was added to fix. The guard tests the string's shape instead.

---

# Round two — what the first pass didn't look at

The five items above were about the repo: its bug, its tests, its CI, its docs. They left the
*reading* untested against the shapes real lecture material comes in. Three findings, all in the core
path, all shipped.

## 6. PowerPoint tables were dropped without a trace

`shapesOf` splits a slide on `<p:sp>`, and a table is not one — it hangs off a `<p:graphicFrame>`.
So a slide whose content was a term table produced **nothing**:

```
=== pptx TABLE ===
lines: []
cards: []
```

The worst of the three, because it was invisible. No card, no residue, no warning — and nothing for
`--llm` to read either, since the model only ever sees residue. A deck built on tables converted to
an empty file with nothing to explain why.

**Fixed** in [pptx.js](src/pptx.js): each `<a:tr>` becomes one line, cells joined by tabs.

## 7. The tab path skipped the label guard

`splitTermDef` short-circuited on a tab and returned before the `NOT_A_TERM` list was ever consulted.
Its comment claimed the sanity checks still applied "by `accept`" — but `accept` checks lengths and
`BOILERPLATE`, never `NOT_A_TERM`. So the list [cards.js](src/cards.js) calls *"the difference
between the rule working and the rule being useless"* did not run on the tab path at all:

```
"Note — see chapter 4"  -> null                              ← refused, correctly
"Note\tsee chapter 4"   -> {front:"Note", back:"see chapter 4"}
```

And the tab path is exactly what the PDF column-gutter rule feeds. On a realistic two-column handout
that was **four garbage cards out of six**, with zero residue — the precise failure the file's own
header argues against.

**Fixed** by splitting the two questions apart. `looksLikeTerm` asks whether the left side names
anything and runs on both paths; the word count, which is only about *where* the split falls, stays
the tab's exemption — a tab states the boundary a dash merely implies. Same handout now:

```
cards produced: 2 (2 are real terms)   ← was 6
residue passages: 1                    ← was 0; --llm can still reach the rest
```

## 8. Word table glossaries produced no cards

The ordinary way to write a glossary in Word is a two-column table. `paragraphsOf` picked up the
`w:p` inside each cell but lost the cell wall, so term and definition arrived as unrelated lines that
paired with nothing.

**Fixed** in [docx.js](src/docx.js), the same way as 6 — with one wrinkle worth its own test:
`paragraphsOf` walks *every* `<w:p>` in the file, cells included, so emitting rows as well would have
put every glossary entry into the deck twice, once paired and once in pieces. `blocksOf` substitutes
rows for the paragraphs inside them rather than adding to them.

## What tied them together

One rule, three formats: **a table row is a line whose cells are separated by tabs** — the same
device [pdf.js](src/pdf.js) already used for a column gutter. The shared walk is `tableRows` in
[xml.js](src/xml.js), which is one function rather than two because DrawingML and WordprocessingML
differ here only in their prefix (`a:tbl/a:tr/a:tc` against `w:tbl/w:tr/w:tc`).

Order mattered: 7 had to be fixed **before** 6 and 8, because tables funnel far more content into the
tab path. Fixing them first would have multiplied the garbage-card leak instead of fixing it.

The header row a glossary table starts with — "Term | Definition" — reads as a card that is true of
every glossary ever written and worth recalling from none, so `term`, `word`, `concept`, `meaning`,
`description` and `explanation` joined the label list. That covers headers wherever they arrive from,
including a two-column PDF, rather than needing a rule per reader.

## Done

- [x] **A slide's table becomes cards instead of vanishing.**
- [x] **A label is refused whether a dash or a tab introduces it** — and a real term still reads
  through a tab, including one too long for the punctuation rule.
- [x] **A Word glossary table becomes cards**, and its entries are not also counted singly.
- [x] **A third column is answer material, not another boundary** — extra tabs would otherwise reach
  the file as columns of their own.

**80 tests**, up from 68. README updated on both: tables under *What it reads*, and the tab's exact
privilege under *How it decides what's a card*.

## Still not doing

Unchanged from above — npm publishing, contributor docs, OCR, PDF bold detection, zip64, new input
formats. One limit added while building tables: **a table nested inside a table's cell** loses the
outer table's remaining rows, because the element walk is non-greedy. Word permits the nesting and a
glossary does not use it, and the failure is missing rows rather than wrong ones. Noted as a
`ponytail` in [xml.js](src/xml.js) and [docx.js](src/docx.js) beside the others.

---

# Round three — the model pass

**9, 10 and 11 shipped.**

Round one was the repo, round two was the reading. Neither looked at [llm.js](src/llm.js), and the
gap shows in the same shape as before: the suite has nine tests naming the model pass, and **not one
of them has ever seen a model reply that worked.** Every existing test asserts on a failure —
unparseable text, a dead server, `provider: none`. The success path, the batching, and the reference
check are executed for the first time by a real user, on their own lecture notes.

That is the round-two lesson again. `--llm` is optional, so an empty deck from it reads as "the
model found nothing" rather than as a bug, which is exactly the kind of silence rounds one and two
kept turning up.

## 9. A Word handout without headings becomes one 7,700-character prompt

`chunk` in [llm.js:67](src/llm.js#L67) batches *between* passages and never splits *within* one:

```js
if (size + block.length > CHUNK && current.length) {   // ← `current.length` is the escape hatch
  chunks.push(current); current = []; size = 0;
}
current.push(block);
```

When `current` is empty the guard short-circuits and the block is pushed whole, however large. So
`CHUNK = 3500` is a floor on batching, not a ceiling on prompt size.

That would be academic if a passage could not get big. It can, because
[docx.js:116](src/docx.js#L116) opens a new section only at a heading — so **a `.docx` with no
Heading styles is one section**, and its residue is the whole document. A lecture handout typed in
Word without using the heading styles is not an exotic input; it is the default way people write
one. Reproduced end to end through the real reader, 40 paragraphs of prose:

```
sections: 1 | cards: 0 | residue entries: 1
residue chars: [ 7709 ]
requests: 1 | prompt chars: [ 7717 ]     ← CHUNK is 3500
```

It scales linearly with the handout: 100 paragraphs is one ~19,000-character request. The size cap
that matters is not ours — Ollama's default context is 4096 tokens, roughly 16,000 characters, and
it does not refuse an over-long prompt. It drops what does not fit. **The tail of the document
silently pushes the beginning of the passage, and eventually the `SYSTEM` prompt with its rules,
out of the model's view** — so the failure is not a crash but cards that quietly stop obeying the
instructions, on the longest documents, where the model pass is worth the most.

**The fix:** split an over-long block on paragraph boundaries before batching, so `CHUNK` bounds
every prompt rather than most of them. The split is on `\n` between leftover lines, which is where
`extract` joined them ([cards.js:311](src/cards.js#L311)) — no new notion of a boundary is needed.
The `[ref]` label has to be repeated on each piece, or every card from the tail loses its section.

## 10. The success path of `--llm` has never been executed by a test

[llm.test.js](test/llm.test.js) is nine tests. Six are `parseCards` on strings, one is
`withoutDuplicates`, one is `provider: none` (which returns before doing anything), one is a dead
server. `expand` has never returned a card in a test.

Everything between the reply and the deck is therefore unverified: the ref check that stops a model
tagging a card onto a slide it never read, the `text.length < 60` skip, the batching in #9, the
retry, and the `onProgress` reporting. `chunk` is not even exported.

None of this needs a model. `expand` reaches the local providers through global `fetch`, so a stub
covers all of it — that is how #9 above was reproduced:

```js
globalThis.fetch = async (url, opts) => ({
  ok: true,
  json: async () => ({ choices: [{ message: { content: '{"cards":[...]}' } }] }),
});
```

Worth asserting: a good reply becomes a card; **an invented `ref` is dropped** (verified by hand —
it is, but nothing holds it there); a passage under 60 characters costs no request; twelve passages
become four batched requests, not twelve; a first reply that is prose triggers exactly one retry;
and the case in #9, which is the assertion that would have caught it.

## 11. On the Claude path, `max_tokens` is now shared with thinking

[llm.js:137](src/llm.js#L137) asks for `max_tokens: 8000` with `model: 'claude-opus-5'` and no
`thinking` field. On Opus 5 that no longer means "8000 tokens of JSON": **thinking is on by default
when the parameter is omitted** — a change from Opus 4.8, where omitting it meant no thinking — and
`max_tokens` caps thinking *plus* the response together.

The failure this produces is bad in a specific way. A truncated reply is invalid JSON, so
`parseCards` returns `null`, which [llm.js:185](src/llm.js#L185) cannot distinguish from a model
that rambled — so it spends a **second** full request on the identical prompt, which truncates in
the same place, and the passage is dropped with `did not come back as JSON`. Two requests billed,
no cards, and a message that names the wrong cause.

Unlike 9 and 10 this one is reasoned from Anthropic's current API documentation, not reproduced —
checking it costs real API calls, so it is worth confirming before changing anything.

**The fix is two lines.** Raise `max_tokens` so thinking has its own room, and read
`stop_reason === 'max_tokens'` where `refusal` is already read one line above
([llm.js:146](src/llm.js#L146)) — a truncated reply should say so and skip the retry, since
re-sending an identical prompt cannot fix a length cap. `effort: 'low'` is already right and should
stay; disabling thinking outright is the wrong lever here, because on Opus 5 that risks `<thinking>`
tags leaking into the visible text, which is precisely what `parseCards` then has to survive.

**Shipped.** Fixed without the live confirmation, because the fix is safe either way: `max_tokens`
is 16000, and `stop_reason === 'max_tokens'` now throws a message naming the cap, which skips the
retry. Tested against a stubbed SDK client: one request, not two. The default model is no longer
pinned either: without `--model`, the newest Opus the key can list is used (`newestClaude`), with
`claude-opus-5-5` as the fallback.

## Order

**10 first**, which reverses round one's ordering and for a reason. There the bug came first because
it produced a wrong deck; here 9 and 11 both fail *quietly and expensively*, and neither can be
demonstrated — or shown fixed — without the stub harness. Then **9**, the one with a reproduction
and a realistic input behind it. **11** last, since it wants confirmation against the live API
before the code moves.

Held to, and the ordering paid for itself: the split assertion was written against the old `chunk`
and failed there before `blocksFor` existed, which is the only reason it is a guard rather than a
description.

## Done (9 and 10)

- [x] **A section too long for one request is split instead of sent whole.** `blocksFor` in
  [llm.js](src/llm.js), cutting on the newline `extract` joined the leftover lines with and
  repeating the `[ref]` label on each piece. The 40-paragraph heading-less handout that produced one
  7,717-character prompt now produces three, of 3,471 / 3,481 / 779 — `CHUNK` is a ceiling now, not
  only a floor.
- [x] **The model pass has tests that watch it succeed, not only fail.** Five in
  [llm.test.js](test/llm.test.js), against a stubbed `fetch` — no model, no server, no network.
  A reply becomes a card; **an invented `ref` is dropped**; a passage under 60 characters costs no
  request; twelve passages become fewer than twelve prompts; a prose reply costs exactly one retry
  and the retry lands.

**85 tests**, up from 80. README updated: the batching is now described where the model pass is,
since `--llm` progress lines count requests rather than sections and a long handout will report more
of them than it used to.

Two things worth knowing that only surfaced in the building:

- **A single line longer than `CHUNK` is still sent whole.** There is no boundary inside one line
  worth trusting, and it is a far smaller object than the document it used to drag along with it.
  Marked as a `ponytail` on `blocksFor` rather than left implicit.
- **The label eats into the budget**, so `room` is `CHUNK` minus the label, not `CHUNK`. A section
  with a long title would otherwise push each of its own pieces slightly over the size the split
  exists to enforce.

## Still not doing

Unchanged. Two things looked at in this round and deliberately left alone:

- **Splitting a section that has no headings into pseudo-sections.** It would shrink the passages in
  #9, but it invents structure the document does not have, and every card's `ref` tag would then
  point at a section number the reader cannot find in their own file. Bounding the prompt is the
  honest fix; re-cutting the document is not.
- **A token counter for prompt sizing.** `CHUNK` is characters, which is a rough proxy for tokens
  and always will be. A real count means a tokenizer per provider, and the thing it would buy —
  packing prompts closer to the true limit — is not worth a dependency when the current problem is
  prompts that exceed it by 5×.

---

# Round four — web pages

## 12. HTML as a fourth input

A reversal of "no new input formats", made deliberately: notes increasingly arrive as a web page — a
saved LMS page, a Google Docs or Notion export, Word's "Save as Web Page" — and QuickMathPlus is the
destination either way. Nothing downstream changed. [html.js](src/html.js) produces the same sections
the other readers do, and the card rules, `merge`, the writers and the import contract are untouched.

The rules it follows are the existing ones. Headings split sections as in Word. A table row is a
tab-joined line. HTML's definition list (`<dt>`/`<dd>`) joins that same path rather than getting a
rule of its own. What is new is only what HTML makes necessary:

- **A stack, not regexes.** HTML leaves `</li>`, `</p>` and `</td>` off routinely, so the element
  walk the Office readers use would misread ordinary pages. A side effect: a table nested in a cell
  stays in that cell and the outer rows survive, which the Office readers' ponytail cannot promise.
- **Furniture removal.** `<nav>`, footers, site headers and sidebars, scripts, hidden elements; and
  when a page has `<main>`, only its inside. Headers and asides inside an article are kept — there
  they hold the article's title and its callout boxes.
- **Bold as CSS decides it.** Google Docs' export marks bold only with generated classes, and its
  clipboard HTML wraps everything in `<b style="font-weight:normal">`. Inline style, then bare-class
  rules from the page's own stylesheet, then the tag — otherwise every bold lead-in in a Docs file is
  either missed or drowned.
- **The declared encoding.** Word writes windows-1252; read as UTF-8 its em dashes become `�` and
  the `Term — definition` rule stops matching. Decoded by table rather than `TextDecoder`: CI caught
  Node 20's decoder reading windows-1252 as plain ISO-8859-1, which returns control characters for
  exactly the em dash and curly quotes — green on 22 and 24, wrong on the version we declare.

Also fixed on the way through, in the shared `decode`: a numeric reference past U+10FFFF threw and
lost the whole file, and `&constructor;` decoded to `Object`'s constructor.

**Checked on a real page, not just fixtures:** Wikipedia's *Glossary of biology* (397 `<dt>`) →
304 cards, all importing into QuickMathPlus. The rest went to residue, for honest reasons — empty
`<dd>`s and definitions over the 300-character limit.

## Still not doing

Unchanged — npm publishing, contributor docs, OCR, PDF bold detection, zip64. Also not in this round:
fetching a URL directly (save the page, or print it to PDF), site-specific cleanup such as
Wikipedia's footnote markers, and CSS beyond bare-class `font-weight`.

---

# Round five — checking the cards (prototype)

## 13. A check on the cards, against their own source

Two checks, pointed at the two different ways a card goes wrong. [verify.js](src/verify.js).

- **Grounding, for model-made cards — free, automatic.** A model-made card is the only kind that can
  contain an invented fact, and the cheapest test for one is a good one: its words should be in the
  passage it cites. Stems let a paraphrase meet its source; a number must match exactly. Failing
  cards are dropped, because they were extras and the cost of teaching a wrong one is high.
- **Review, for every card — `--verify <provider>`.** Asks a model whether a card can be studied as
  written. Rule-made cards cannot be unsupported, but they can be useless out of context (`Function`),
  and no string check sees that. Flagged cards are tagged `check`, not removed.

The model plumbing is shared rather than copied: `ask` in [llm.js](src/llm.js) is now the one way to
reach any provider, used by both passes.

**Tested:** the grounding rules on paraphrase against invention; review's batching, reply parsing,
retry, and every failure path through a stand-in model; and the full CLI path over real HTTP against
a fake LM Studio server — an invented "Aquaporin … 1992" card dropped, a vague "Function" card
tagged, and the deck importing into QuickMathPlus.

**Not yet tested:** how a real model *judges*. Nothing here has run against Ollama, LM Studio or
Claude, so the review prompt's false-alarm rate is unknown. That is the thing to measure before this
leaves prototype — run `--verify` on a few real decks and read every flag.

Open questions: the one-in-three rephrasing allowance is a guess to be tuned against real model
output; `--llm ollama` without a running server still fails the whole run from `defaultModel` (a
pre-existing inconsistency with the "a dead provider costs one passage" rule; `--verify` handles the
same case gracefully); and on `claude`, the server-side refusal fallback is not enabled. The review reaches Claude through
the same `ask`, so the [11](#11-on-the-claude-path-max_tokens-is-now-shared-with-thinking) fix and
the newest-Opus default apply to both passes.

---

# Round six — study sheets

A second output beside the cards: a general-review sheet for an exam, built from a course's decks.
The judgement in it (writing notes, merging them) is done by a model against
[TEMPLATE.md](TEMPLATE.md). Everything that can be checked instead of trusted is `study.js`.

Scoped against five real 2026 lecture decks (274 slides) before any code was written. That check
changed the plan twice:

- **No native Office Math at all.** All 86 equations are Equation Editor 3.0 or MathType OLE objects,
  which are pictures to everything except the program that made them. The planned OMML → LaTeX
  converter would have had nothing to convert. What was built instead: count each equation, record
  its box, and crop it from a high-resolution render so it can be read at full size. LibreOffice
  keeps these objects as raw OLE even with its MathType import switched on, so it can't decode them
  either.
- **Two silent losses in the reader that the decks exposed.** Symbol-font Greek (249 characters, e.g.
  `F_β Score` read as `F_ Score`) and 297 superscript/subscript runs (`w_ij` read as `wij`). Both are
  fixed, and the Greek fix improves card text too.

## Shipped

- [x] **Slides in presentation order** (`sldIdLst`), with **hidden slides** kept and marked.
- [x] **`mc:Fallback` ignored**, so an equation isn't also a picture and a text box isn't read twice.
- [x] **Visuals per slide**: pictures, charts, SmartArt, equation objects with boxes, other OLE,
  diagrams drawn from groups and connectors. Each slide says *why* it needs an image.
- [x] **Symbol font decoded**, [symbol.js](src/symbol.js), tested at both ends of the table.
- [x] **Rendering**: LibreOffice → PDF with hidden slides exported (its default drops them, which was
  verified), page count checked against slide count, pdfjs + `@napi-rs/canvas` → PNG, and an
  equation crop from a 4800px render.
- [x] **Checks**: coverage (every slide cited or skipped, every citation real), merge preservation
  (nothing cited in the notes is dropped from the sheet), concept index, review page.
- [x] **Resumable**: content hashes and versions in `manifest.json` and in each notes file's stamp.

`@napi-rs/canvas` became a declared dependency instead of an incidental optional one of pdfjs, pinned
to 1.0.10. 1.0.12 was hours old when this was written.

## Still not doing

- **Decoding Equation Editor / MathType objects to LaTeX.** That means MTEF v3 and v5 inside OLE
  compound files. The nearest maintained tool is Ruby → MathML ([mathtype_to_mathml]). Equations are
  read from crops instead, and the review page puts every formula beside its crop. Revisit if review
  finds misread formulas.
- **OMML → LaTeX** for native Office Math. It's flagged so the slide goes to an image, but not read.
  Build it when a deck uses native equations.
- **.docx input to `study.js`.** Lectures arrive as slides. (PDF input shipped in round eight.)

[mathtype_to_mathml]: https://github.com/jure/mathtype_to_mathml

---

# Round seven — an optional GUI

[src-tauri/](src-tauri/) — a Tauri 2 window with two native Windows file dialogs (pick inputs, pick
output) and a Convert button. The Rust side is dialogs plus spawning `node illuminate.js`, so the
CLI stays the single implementation. Optional: no change to the Node project or its dependencies;
`npm run app` to start it. A first browser-served attempt was dropped for this.

**Redesigned** (second pass): drag and drop, format and AI-pass options with live
provider status from `--check`, decks as one / one per file / chosen per file (groups A–D), a folder
instead of a save path with a warning before any file is replaced, and per-deck results with card
counts, notes, Open and Show in folder. Follows the system light/dark theme; accent #4F46E5. Still
one CLI call per deck, so the rules have one implementation.

**Verified:** `cargo check` is clean, and the redesigned window was run and reported as looking good.
No automated test covers the Rust side.

**Status:** 144 Node tests passing, 1 skipped (LibreOffice render). Items 1–12 shipped; 13 is a
prototype.

## Next

1. **Take #13 out of prototype.** Run `--verify` against a real model on a few decks and read every
   flag; the review prompt's false-alarm rate is the unknown.
2. **GUI: `--verify`.** The GUI reads HTML now, but has no switch for the review pass yet.
3. **GUI: study sheets.** `study.js build/coverage/review` behind a folder picker; long renders need
   progress reporting, which one `invoke` doesn't give.
4. **Bundling.** The app finds `illuminate.js` through its source path, so it only runs from a clone.
   An installer needs Node as a sidecar.
5. **OMML → LaTeX**, only if a deck turns up using native equations.

Not doing, unchanged: npm publishing, contributor docs, OCR, PDF bold detection, zip64. Added: **a second implementation of the rules for the GUI** — it shells out to the CLI.

---

# Round eight — PDF lectures in `study.js`

The first PDF course: a DSP lecture (69 pages, LaTeX Beamer) that came in as a PDF. The card
pipeline on it was scored by hand first: 149 cards, about 10 readable (~6%). Most were display
equations shredded line by line: a fraction's numerator, main line and denominator sit at three
heights and come out as three lines (`2 1−z−1` / `T 1+z`). Flashcards built from text can't carry
those. A study sheet with the formula read from a crop can.

## Shipped

- [x] **`study.js build` takes `.pdf`.** Page N is slide N. `readPdfSlides` in [pdf.js](src/pdf.js)
  returns the same section shape the .pptx reader does, so `buildLecture`, notes, coverage, review
  and the merge are unchanged.
- [x] **Display equations found by shape.** Each line is read as maths, fragment or prose: words
  are counted only in text fonts, and maths shows up as TeX/Cambria/MathType math fonts, operators,
  Greek, or digits with no word beside them. Close runs of maths become one equation, plus any
  sentence a fraction is set into. Checked by rendering the crops of the real deck and reading them:
  sums with limits, nested fractions, square roots and a full design derivation all come out whole.
  On that deck: 97 equations on 60 of 69 slides.
- [x] **Equations in reading order.** The formula's pieces leave `slides.md`, and
  `[equation k → crop]` takes their place, between the prose before and after. The pieces stay in
  `slides.json` (`visuals.equations[].text`) for searching.
- [x] **Pictures and drawn figures** are counted against the deck's median, so a theme's header bar
  and logo are decoration. Fraction bars and table rules are one-dimensional and don't count.
- [x] **No LibreOffice for a PDF.** It's looked for only when a .pptx is in the run.
- [x] **Crops are redone when the boxes found change**, recorded as `render.boxes` in the manifest.
  A .pptx's boxes come from the deck, but a PDF's come from the reader, so a better reader has to
  invalidate old crops even when the file is unchanged. Extractor version 5 → 6.
- [x] Tests: synthetic PDFs (the fixture now takes a font name per run and filled rectangles) for a
  stacked fraction, a fraction inside a sentence, things that aren't equations (page numbers, a
  date, a label, a wrapped tail), math-font recognition, figure vs decoration, and the card reader
  left unchanged. Each check was confirmed to fail when its logic is removed. Plus a CLI run that
  renders a PDF lecture with LibreOffice hidden. Card output on both real PDFs is byte-identical to
  before.

## Next

1. **Card readability on PDFs**, scored against hand grades of the DSP deck kept in `TestBank/`
   (gitignored): join wrapped definition lines, reject equation fragments as cards (the line kinds
   above already do that), add the slide title to fronts that need it, and split pages into columns
   before forming lines (the two-column practice exam).
2. **Overlay detection** for Beamer `pause` decks: consecutive pages where each one's text contains
   the previous one's could be marked as reveal steps, like hidden slides.
