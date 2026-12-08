/**
 * PDFs.
 *
 * This is the one format worth a dependency. A .pptx is a zip of XML and yields to a regex; a PDF is
 * a graph of indirect objects with its own compression, its own font encodings, and text positioned
 * by matrix rather than written in order — "extract the text" means reassembling lines from glyph
 * coordinates, and the correct-on-real-files version of that is thousands of lines. pdfjs is the
 * same engine Firefox renders PDFs with, so it has met every strange file already.
 *
 * What pdfjs does *not* do is decide what a line is. It hands back positioned fragments; grouping
 * them into lines and spotting the two-column layout of a glossary is this file's job, and it is the
 * reason PDFs can produce good cards at all. A plain text dump destroys that geometry — and with it
 * the only reliable signal that "Osmosis" and the paragraph 100pt to its right are a term and its
 * definition rather than one run-on sentence.
 *
 * Two readers share that work. `readPdf` is the card pipeline's: text only. `readPdfSlides` is the
 * study pipeline's, for lectures distributed as PDF (a LaTeX Beamer deck, a deck someone printed):
 * it also finds each page's display equations, pictures and drawings, which is what the .pptx reader
 * reports from the slide XML and what tells a note-writer to look at the page instead of its text.
 */

import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

import { isFurniture } from './doc.js';

/** Below this much text across the whole file, there is no text layer worth reading. */
const MIN_TEXT = 40;

/**
 * Fonts that only ever set mathematics: TeX's math italic, symbols and extensions (CMMI, CMSY, CMEX
 * and the AMS sets), their Latin Modern, txfonts/newtx and STIX successors, Word's Cambria Math, and
 * MathType's Symbol and MT Extra. Matched after the six-letter subset prefix (`ABCDEF+`) is removed.
 */
const MATH_FONT = new RegExp('^(?:CMMI|CMSY|CMEX|CMBSY|MSAM|MSBM|EUFM|EUSM|EUEX|EURM|RSFS|LMMath|LatinModernMath'
  + '|STIX\\w*Math|XITSMath|CambriaMath|Cambria-Math|AsanaMath|TeXGyre\\w*Math|MTExtra|MT-Extra|Symbol'
  + '|txmi|txsy|txex|pxmi|pxsy|pxex|NewTXMI|ntxmi|ntxsy|ntxex|rtxmi|MathematicalPi)', 'i');

/**
 * Characters that are mathematics in any font: operators, relations, arrows, Greek, and Unicode's
 * mathematical alphanumerics (which is how Cambria Math's italic letters arrive).
 */
const MATH_CHAR = /[=+±∓×÷−≤≥≠≈≡∝∑∏∫∮√∞∂∇⇒⇐⇔→←↔↦∈∉⊂⊃⊆⊇∪∩∀∃∴∵∼≅⊥∥′Α-ωϑϕϵ]|[\u{1D400}-\u{1D7FF}]/gu;

/** Words that are names of functions inside a formula, not prose around it. */
const MATH_WORDS = new Set(['sin', 'cos', 'tan', 'log', 'exp', 'sinc', 'max', 'min', 'lim', 'arg', 'det', 'sgn',
  'sinh', 'cosh', 'tanh', 'atan', 'arctan', 'mod', 'inf', 'sup']);

/**
 * Group positioned fragments into lines.
 *
 * Same line means same baseline, within half a line's height — fragments on one visual line rarely
 * share a y value exactly, because superscripts, inline maths and font changes all nudge it.
 */
function linesFrom(items, fontOf = () => '') {
  const glyphs = items
    .filter((it) => it.str && it.str.trim() !== '')
    .map((it) => ({
      text: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height || 10, font: fontOf(it.fontName),
    }))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const lines = [];
  for (const glyph of glyphs) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - glyph.y) <= Math.max(2, glyph.h * 0.5)) {
      line.parts.push(glyph);
      line.h = Math.max(line.h, glyph.h);
    } else {
      lines.push({ y: glyph.y, h: glyph.h, parts: [glyph] });
    }
  }

  for (const line of lines) line.parts.sort((a, b) => a.x - b.x);
  return lines;
}

/**
 * Join one line's fragments, marking a column break with a tab.
 *
 * The tab is not cosmetic: `splitTermDef` already treats a tab as an explicit, deliberate separator
 * — that is how Word glossaries arrive — so turning the geometry into a tab here lets the layout of
 * a two-column PDF glossary use the rule that already exists instead of needing one of its own.
 *
 * A gap earns a tab only when it is wide relative to the type size. Word spacing is a fraction of the
 * font height; a column gutter is multiples of it, and scaling the threshold to the text means it
 * holds for a footnote and a heading alike.
 */
function textOf(line) {
  let out = line.parts[0].text;
  for (let i = 1; i < line.parts.length; i++) {
    const prev = line.parts[i - 1];
    const part = line.parts[i];
    const gap = part.x - (prev.x + prev.w);
    if (gap > Math.max(12, part.h * 1.5)) out += '\t';
    else if (gap > part.h * 0.15 && !/\s$/.test(out)) out += ' ';
    out += part.text;
  }
  return out;
}

/** Open a PDF, refusing one with no text layer, and hand each page to `perPage` in order. */
async function eachPage(buf, perPage) {
  // The loading task, not the document, is what pdfjs v6 lets you destroy.
  const task = pdfjs.getDocument({
    data: new Uint8Array(buf),
    useSystemFonts: true,
    isEvalSupported: false,
    verbosity: 0,
  });

  const results = [];
  let total = 0;
  try {
    const doc = await task.promise;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const result = await perPage(page, n);
      total += result.textLength;
      results.push(result);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }

  if (total < MIN_TEXT) {
    throw new Error(
      'this PDF has no text layer — it is probably scanned pages or images. '
      + 'Illuminate cannot read those (that needs OCR, which is not built).',
    );
  }
  return results;
}

/**
 * Split a page's lines into its heading and its body.
 *
 * The biggest type on the page, if it is also at the top of it, is that page's heading. Font size is
 * the only thing a PDF preserves about a heading — the structure that said so is gone.
 */
function headingOf(lines) {
  const biggest = Math.max(0, ...lines.map((l) => l.h));
  const isTitle = lines.length > 1 && lines[0].h === biggest
    && biggest > (lines[1]?.h ?? 0) * 1.15 && textOf(lines[0]).length <= 80;
  return { title: isTitle ? textOf(lines[0]) : '', body: lines.slice(isTitle ? 1 : 0) };
}

// ponytail: every run is reported unbolded. A PDF records bold as a different embedded font whose
// name may or may not say so, which is a guess where the other formats have a flag — and the
// column-gap tab above already covers the layout this would have helped with.
const asLine = (text, extra = {}) => ({ runs: [{ text, bold: false, ...extra }], level: 0 });

/**
 * Read a PDF into sections, one per page.
 *
 * @param {Buffer} buf
 * @returns {Promise<Array<{title: string, ref: string, lines: Array, notes: string}>>}
 */
export async function readPdf(buf) {
  return eachPage(buf, async (page, n) => {
    const lines = linesFrom((await page.getTextContent()).items).filter((l) => textOf(l).trim() !== '');
    const { title, body } = headingOf(lines);
    return {
      title,
      ref: `page-${n}`,
      notes: '',
      lines: body.map((l) => asLine(textOf(l))),
      textLength: lines.reduce((sum, l) => sum + textOf(l).length, 0),
    };
  }).then((pages) => pages.map(({ textLength, ...section }) => section));
}

/* -------------------------------------------------------------------------- */
/* Lecture slides                                                             */
/* -------------------------------------------------------------------------- */

/**
 * What kind of line this is, for finding display equations.
 *
 * - `math`: at most one word of prose, and something mathematical — a math font or an operator, or
 *   with no word at all, a digit or bracket. `h(n) = ha(nT)`, a fraction's numerator `s + a`.
 * - `fragment`: at most one word and nothing mathematical — `Ak`, `p p`, `s c`. On its own it could be
 *   a figure label; beside an equation it is the subscript or numerator the line-grouper split off.
 * - `prose`: two or more words. Inline maths in a sentence leaves it prose, and its text is kept.
 *
 * Words are counted only in text set in non-math fonts, and only runs of three letters or more, so
 * the single italic letters of a formula and its `sin` and `log` do not read as a sentence.
 */
function kindOf(line) {
  let chars = 0;
  let math = 0;
  const textParts = [];
  for (const part of line.parts) {
    const n = [...part.text.replace(/\s/g, '')].length;
    chars += n;
    if (MATH_FONT.test(part.font)) math += n;
    else {
      math += (part.text.match(MATH_CHAR) ?? []).length;
      textParts.push(part);
    }
  }
  const prose = textParts.length ? textOf({ parts: textParts }) : '';
  const words = prose.split(/[^A-Za-z]+/).filter((w) => w.length >= 3 && !MATH_WORDS.has(w.toLowerCase())).length;
  if (!chars) return 'empty';
  if (words >= 2) return 'prose';
  if (math) return 'math';
  // Digits and brackets with no word beside them are a formula's (`2 1−z−1`, `(1)`); beside a word
  // they are a date or a label (`Nov, 2025`, `Figure 3`).
  if (!words && /[\d()[\]|^_<>/]/.test(line.parts.map((p) => p.text).join(''))) return 'math';
  return 'fragment';
}

/**
 * Group a page's lines into display equations.
 *
 * TeX sets a display equation as glyphs at several heights — a fraction's numerator and denominator,
 * sub- and superscripts dropped below or raised above the line — and every height becomes its own
 * line of text, which reads as `2 1−z−1` and `T 1+z`. The text is past saving, but the *region* is
 * not: lines that are maths, close together, are one equation, and a crop of that region from the
 * rendered page is the formula exactly as the lecturer wrote it.
 *
 * Three passes:
 *
 * 1. Runs of `math` and `fragment` lines, each close to the one before it — within about two line
 *    heights from maths to maths (a sum's limits sit that far below it), one from anything else.
 * 2. A prose line directly against a run (closer than ordinary line spacing) holds part of the
 *    formula — the sentence a fraction is set into, `Given H(s) = ⅟(s+a), find h(n)` — so it joins
 *    the box. Its text is kept: it is readable, and dropping it would lose the sentence.
 * 3. Two runs that took in the same prose line are one formula with a sentence through the middle.
 *
 * A run with no `math` line is not an equation, however close its lines. A lone short line (`+∞ )`,
 * the tail of a wrapped sentence) is not one either. A lone longer line is an equation that came out
 * on one baseline, `h(n) = ha(nT)`, so it keeps its text as well as getting a crop: only the crop
 * can say that the `a` was a subscript.
 *
 * @returns {Array<{lines: number[], keep: Set<number>}>} line indices per equation, in order, and
 *          which of those keep their text
 */
function equationsIn(lines) {
  const kinds = lines.map(kindOf);
  const near = (a, b, factor) => Math.abs(lines[a].y - lines[b].y) <= factor * Math.max(lines[a].h, lines[b].h);
  const formula = (i) => kinds[i] === 'math' || kinds[i] === 'fragment';

  let runs = [];
  for (let i = 0; i < lines.length; i++) {
    if (!formula(i)) continue;
    const run = runs.at(-1);
    const last = run?.lines.at(-1);
    if (run && last === i - 1 && near(last, i, kinds[last] === 'math' && kinds[i] === 'math' ? 1.9 : 1.2)) {
      run.lines.push(i);
    } else {
      runs.push({ lines: [i], keep: new Set() });
    }
  }
  runs = runs.filter((r) => r.lines.some((i) => kinds[i] === 'math'));

  for (const run of runs) {
    const first = run.lines[0];
    const last = run.lines.at(-1);
    if (kinds[first - 1] === 'prose' && near(first - 1, first, 1.1)) run.lines.unshift(first - 1);
    if (kinds[last + 1] === 'prose' && near(last, last + 1, 1.1)) run.lines.push(last + 1);
    for (const i of run.lines) if (kinds[i] === 'prose') run.keep.add(i);
  }

  const merged = [];
  for (const run of runs) {
    const prev = merged.at(-1);
    if (prev && prev.lines.at(-1) >= run.lines[0]) {
      for (const i of run.lines) if (i > prev.lines.at(-1)) prev.lines.push(i);
      for (const i of run.keep) prev.keep.add(i);
    } else {
      merged.push(run);
    }
  }

  return merged.filter((run) => {
    if (run.lines.length > 1) return true;
    const chars = textOf(lines[run.lines[0]]).replace(/\s/g, '').length;
    run.keep.add(run.lines[0]);
    return chars >= 6;
  });
}

/** The box around some lines, as fractions of the page measured from its top-left corner. */
function boxOf(lines, viewport) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const line of lines) {
    for (const p of line.parts) {
      // Ascent above the baseline and descent below it, as a share of the type size. Generous on
      // purpose: the crop is padded again when drawn, and a clipped exponent is worse than margin.
      // 0.5 below: TeX's big delimiters (CMEX) hang well under the baseline they are set on.
      for (const [x, y] of [[p.x, p.y + p.h], [p.x + p.w, p.y - p.h * 0.5]]) {
        const [vx, vy] = viewport.convertToViewportPoint(x, y);
        left = Math.min(left, vx);
        right = Math.max(right, vx);
        top = Math.min(top, vy);
        bottom = Math.max(bottom, vy);
      }
    }
  }
  const clamp = (v) => Math.min(1, Math.max(0, v));
  const x = clamp(left / viewport.width);
  const y = clamp(top / viewport.height);
  return { x, y, w: clamp(right / viewport.width) - x, h: clamp(bottom / viewport.height) - y };
}

/** What a page draws besides text: placed images, and paths big enough to be a figure. */
function drawingsOf(operators) {
  let images = 0;
  let shapes = 0;
  operators.fnArray.forEach((fn, i) => {
    if (fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject) images++;
    if (fn === pdfjs.OPS.constructPath) {
      // The last argument is the path's bounding box. A fraction bar, a table rule and an underline
      // are all one dimension wide; an axis frame, a block diagram or a plotted curve is not.
      const [x0, y0, x1, y1] = Object.values(operators.argsArray[i]?.at(-1) ?? {});
      if (Math.abs(x1 - x0) > 4 && Math.abs(y1 - y0) > 4) shapes++;
    }
  });
  return { images, shapes };
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
};

/**
 * Read a lecture distributed as a PDF, one section per page, in the shape the .pptx reader gives
 * the study pipeline: a number, a title, lines, and `visuals` saying what the text cannot carry.
 *
 * Each display equation is taken out of the text and replaced by a marker line where it stood, so
 * the extracted lecture reads in order — prose, then `[equation 2]`, then the prose after it — with
 * the formula's box recorded for the renderer to crop. What the equation's lines extracted to is
 * kept beside the box, for searching, but not shown as if it were readable.
 *
 * Pictures and drawn shapes are counted against the deck's own median, because a theme draws the
 * same header bar and logo on every page and those are decoration, not figures.
 *
 * @param {Buffer} buf
 */
export async function readPdfSlides(buf) {
  const pages = await eachPage(buf, async (page, n) => {
    const operators = await page.getOperatorList();
    // The operator list is what loads the page's fonts, so only now does a font id have a name.
    const fontOf = (id) => {
      try {
        return String(page.commonObjs.get(id)?.name ?? '').replace(/^[A-Z]{6}\+/, '');
      } catch {
        return '';
      }
    };
    const viewport = page.getViewport({ scale: 1 });
    const lines = linesFrom((await page.getTextContent()).items, fontOf).filter((l) => textOf(l).trim() !== '');
    const heading = headingOf(lines);
    const { title } = heading;
    // Furniture goes before the equations are looked for: "2 / 69" is digits and a slash, which is
    // every signal of a formula, and would otherwise be cropped from the corner of every page.
    const body = heading.body.filter((l) => !isFurniture(textOf(l)));

    const equations = [];
    const placed = new Map(); // first line index → equation number
    const dropped = new Set();
    for (const cluster of equationsIn(body)) {
      const k = equations.length + 1;
      equations.push({
        kind: 'display',
        box: boxOf(cluster.lines.map((i) => body[i]), viewport),
        text: cluster.lines.map((i) => textOf(body[i])).join('\n'),
      });
      placed.set(cluster.lines[0], k);
      for (const i of cluster.lines) if (!cluster.keep.has(i)) dropped.add(i);
    }

    const out = [];
    body.forEach((line, i) => {
      // The marker names its page so that no two pages share one: text repeated on most pages is
      // removed as a running header, and a math-heavy deck has an "equation 1" on nearly all of them.
      if (placed.has(i)) out.push(asLine(`[equation ${placed.get(i)}, page ${n}]`, { equation: placed.get(i) }));
      if (!dropped.has(i)) out.push(asLine(textOf(line)));
    });

    return {
      number: n,
      title,
      ref: `page-${n}`,
      notes: '',
      lines: out,
      equations,
      drawings: drawingsOf(operators),
      textLength: lines.reduce((sum, l) => sum + textOf(l).length, 0),
    };
  });

  const baseImages = median(pages.map((p) => p.drawings.images));
  const baseShapes = median(pages.map((p) => p.drawings.shapes));
  return pages.map(({ textLength, drawings, equations, ...section }) => ({
    ...section,
    visuals: {
      equations,
      pictures: Math.max(0, drawings.images - baseImages),
      drawn: Math.max(0, drawings.shapes - baseShapes),
    },
  }));
}
