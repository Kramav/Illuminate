/** The PDF reader, against real PDF bytes read by the real pdfjs. */

import test from 'node:test';
import assert from 'node:assert/strict';

import { readPdf, readPdfSlides } from '../src/pdf.js';
import { buildDoc } from '../src/doc.js';
import { extract } from '../src/cards.js';
import { makePdf } from './pdf-fixture.js';

const glossaryPage = [
  { x: 72, y: 720, size: 18, text: 'Cell Transport' },
  { x: 72, y: 690, text: 'Osmosis' },
  { x: 240, y: 690, text: 'the movement of water across a membrane' },
  { x: 72, y: 660, text: 'Diffusion' },
  { x: 240, y: 660, text: 'movement from high to low concentration' },
];

test('groups positioned fragments back into lines, top to bottom', async () => {
  const [page] = await readPdf(makePdf([glossaryPage]));
  assert.equal(page.ref, 'page-1');
  assert.equal(page.lines.length, 2);
  assert.match(page.lines[0].text ?? page.lines[0].runs[0].text, /^Osmosis/);
});

test('the largest type at the top of a page is its heading', async () => {
  const [page] = await readPdf(makePdf([glossaryPage]));
  assert.equal(page.title, 'Cell Transport');
  const body = page.lines.map((l) => l.runs[0].text).join('\n');
  assert.ok(!body.includes('Cell Transport'), 'the heading was also emitted as a body line');
});

test('a column gutter becomes a tab, so the glossary rule reads it', async () => {
  const [page] = await readPdf(makePdf([glossaryPage]));
  assert.equal(page.lines[0].runs[0].text, 'Osmosis\tthe movement of water across a membrane');
});

test('ordinary word spacing does not become a tab', async () => {
  // Same line, consecutive words at natural spacing — the gap must stay a space or the sentence
  // would be split into a term and a definition that were never one.
  const [page] = await readPdf(makePdf([[
    { x: 72, y: 700, text: 'Water always moves' },
    { x: 175, y: 700, text: 'towards the concentrated side' },
  ]]));
  const text = page.lines[0].runs[0].text;
  assert.ok(!text.includes('\t'), text);
});

test('a two-column PDF glossary comes out as cards', async () => {
  const doc = buildDoc('handout.pdf', await readPdf(makePdf([glossaryPage])));
  const { cards } = extract(doc);
  assert.deepEqual(cards.map((c) => c.front).sort(), ['Diffusion', 'Osmosis']);
  assert.equal(cards.find((c) => c.front === 'Osmosis').back,
    'the movement of water across a membrane');
  assert.deepEqual(cards[0].tags, ['handout', 'page-1']);
});

test('every page becomes its own section', async () => {
  const pages = await readPdf(makePdf([
    [{ x: 72, y: 700, text: 'Osmosis: water movement across a membrane' }],
    [{ x: 72, y: 700, text: 'Glycolysis: the breakdown of glucose to pyruvate' }],
  ]));
  assert.deepEqual(pages.map((p) => p.ref), ['page-1', 'page-2']);
});

test('a PDF with no text layer says so instead of writing an empty deck', async () => {
  // A scanned document parses perfectly well and simply contains no text — the failure we want is a
  // clear one, not a deck of zero cards that looks like the rules did badly.
  await assert.rejects(
    () => readPdf(makePdf([[{ x: 72, y: 700, text: 'x' }]])),
    /no text layer/,
  );
});

/* -------------------------------------------------------------------------- */
/* Lecture slides                                                             */
/* -------------------------------------------------------------------------- */

const SIZE = 12;
// The fixture writes latin1 in Helvetica's standard encoding, so the maths here is spelled with ASCII
// operators; the reader treats `-` and `+` the way it treats `−` and `∞` in a real file.
// A fraction, as TeX sets one: numerator and denominator a few points above and below the line the
// formula sits on, each far enough off it to be grouped as a line of its own.
const fraction = (x, y, left, top, bottom) => [
  { x: x + 60, y: y + 8, text: top },
  { x, y, text: left },
  { x: x + 60, y: y - 8, text: bottom },
];

const derivationPage = [
  { x: 72, y: 740, size: 20, text: 'How to find H(z)' },
  { x: 72, y: 700, text: 'Partial fractions give the analog response' },
  ...fraction(150, 660, 'H(s) =', 'Ak', 's - sk'),
  { x: 72, y: 620, text: 'and each pole maps to the z-plane' },
];

test('slides: a display equation becomes a marker where it stood, with a box to crop', async () => {
  const [page] = await readPdfSlides(makePdf([derivationPage]));
  assert.equal(page.number, 1);
  assert.equal(page.title, 'How to find H(z)');
  assert.deepEqual(page.lines.map((l) => l.runs[0].text), [
    'Partial fractions give the analog response',
    '[equation 1, page 1]',
    'and each pole maps to the z-plane',
  ]);
  assert.equal(page.lines[1].runs[0].equation, 1);

  const [eq] = page.visuals.equations;
  assert.equal(page.visuals.equations.length, 1);
  assert.equal(eq.kind, 'display');
  assert.match(eq.text, /Ak\nH\(s\) =\ns - sk/, 'what the lines read as is kept beside the box');
  // The box spans the three lines (y 652–668 in a 792pt page, measured from the top) and nothing else.
  assert.ok(eq.box.y < (792 - 668) / 792 && eq.box.y + eq.box.h > (792 - 652) / 792, JSON.stringify(eq.box));
  assert.ok(eq.box.y > (792 - 700) / 792, 'the prose line above was swallowed into the box');
  assert.ok(eq.box.x <= 150 / 612 && eq.box.x + eq.box.w > 210 / 612, JSON.stringify(eq.box));
});

test('slides: a sentence with a fraction set into it keeps its text, and is inside the crop', async () => {
  const [page] = await readPdfSlides(makePdf([[
    { x: 72, y: 740, size: 20, text: 'Example' },
    ...fraction(72, 692, 'Given H(s) =      , find h(n) and H(z).', 's + a', '(s + a)2 + b2'),
  ]]));
  const text = page.lines.map((l) => l.runs[0].text);
  assert.equal(text.length, 2, text.join(' / '));
  assert.equal(text[0], '[equation 1, page 1]');
  // The gap the fraction leaves in the sentence is wide enough to be read as a column break.
  assert.match(text[1], /^Given H\(s\) =\s+, find h\(n\) and H\(z\)\.$/);
  assert.ok(page.visuals.equations[0].box.x <= 72 / 612, 'the sentence half of the formula was left out of the crop');
});

test('slides: page numbers, dates, labels and a wrapped tail are not equations', async () => {
  const [page] = await readPdfSlides(makePdf([[
    { x: 72, y: 700, text: '2. Non-causal (causal IIR only extends to' },
    { x: 72, y: 684, text: '+ 1 )' },
    { x: 72, y: 600, text: 'Nov, 2025' },
    { x: 72, y: 500, text: 'Ak' },
    // Three digits: a short page number is already too short to be an equation, a long one is not.
    { x: 540, y: 40, text: '112 / 140' },
  ]]));
  assert.deepEqual(page.visuals.equations, []);
  assert.ok(page.lines.some((l) => l.runs[0].text === '+ 1 )'), 'the tail of a sentence lost its text');
});

test('slides: letters set in a TeX math font are maths; the same letters in a text font are not', async () => {
  const line = (font) => [{ x: 72, y: 700, text: 'Signals and systems overview' }, { x: 72, y: 660, text: 'x y z w v u', font }];
  const [math, text] = await readPdfSlides(makePdf([line('CMMI10'), line('Helvetica')]));
  assert.equal(math.visuals.equations.length, 1);
  assert.equal(text.visuals.equations.length, 0);
});

test('slides: a drawn figure counts, a theme\'s header bar and a fraction rule do not', async () => {
  const bar = { rect: [0, 760, 612, 32] };
  const plain = [bar, { x: 72, y: 700, text: 'Plain slide with some words on it' }];
  const [first, figure] = await readPdfSlides(makePdf([plain, [
    ...plain,
    { rect: [100, 300, 150, 100] }, { rect: [300, 300, 150, 100] }, // two framed plots
    { rect: [72, 600, 200, 0.5] }, // a rule: one-dimensional
  ], plain]));
  assert.equal(first.visuals.drawn, 0);
  assert.equal(figure.visuals.drawn, 2);
});

test('slides: the card reader is unchanged — no markers, the equation\'s lines left for the rules', async () => {
  const [page] = await readPdf(makePdf([derivationPage]));
  const text = page.lines.map((l) => l.runs[0].text);
  assert.ok(!text.some((t) => t.includes('[equation')), text.join(' / '));
  assert.ok(text.includes('H(s) ='));
});
