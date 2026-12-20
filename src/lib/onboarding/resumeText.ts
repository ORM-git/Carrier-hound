/**
 * src/lib/onboarding/resumeText.ts
 *
 * Server-side, edge-safe text extraction for onboarding resume uploads (PDF / DOCX),
 * including LinkedIn "Save to PDF" exports. No Node APIs and no third-party parser:
 * Uint8Array + the platform DecompressionStream only, so it runs on Cloudflare Pages.
 *
 * Scope is deliberately narrow: get readable text out of text-based PDFs (simple fonts
 * and Type0/Identity-H fonts with a ToUnicode CMap) and DOCX body text. Image-only
 * (scanned) PDFs and encrypted PDFs yield no text and a reason; nothing here throws.
 */

import { isValidDocxZip } from "./step2Resume";
export type ResumeTextFailure =
  | "no_text"
  | "scanned_pdf"
  | "parse_error"
  /** The text was read and carries no CV signal at all: an application form, a cover letter, a blank template. */
  | "not_a_resume"
  /** The text was read but is an encoding artifact rather than words: a font or encoding problem in the file. */
  | "garbled_text";

export interface ResumeTextResult {
  text: string;
  failure: ResumeTextFailure | null;
}

/** Cap on inflated bytes per stream and in total (zip-bomb guard). */
const MAX_STREAM_OUT = 8 * 1024 * 1024;
const MAX_TOTAL_OUT = 24 * 1024 * 1024;
const MAX_OBJECTS = 20000;
const MAX_TEXT_CHARS = 40000;
/** Fewer meaningful characters than this means "no usable text". */
const MIN_TEXT_CHARS = 40;

/** Budgets for PDF parsing to bound CPU and memory on adversarial inputs. */
export const MAX_CMAP_ENTRIES = 8192;
export const MAX_WIDTHS_ENTRIES = 8192;
export const MAX_PARSED_PAGES = 20;
export const MAX_DECODED_STREAMS = 50;
export const MAX_DOC_FONTS = 128;
export const MAX_DOC_CMAP_ENTRIES = 8192;
export const MAX_DOC_WIDTH_ENTRIES = 8192;
export const MAX_DOC_PARSE_WORK = 65536;
export const MAX_DOC_CMAP_DEST_BYTES = 131072;
export const MAX_CMAP_CODE_BYTES = 4;
export const MAX_CMAP_DEST_BYTES = 64;

export class CmapBudgetExhaustedError extends Error {
  constructor(message = "CMap budget exhausted") {
    super(message);
    this.name = "CmapBudgetExhaustedError";
  }
}

export class DocParseBudget {
  fontsCount = 0;
  cmapEntries = 0;
  cmapDestBytes = 0;
  widthEntries = 0;
  workUnits = 0;
  exhausted = false;

  constructor(
    public readonly maxFonts = MAX_DOC_FONTS,
    public readonly maxCmapEntries = MAX_DOC_CMAP_ENTRIES,
    public readonly maxWidthEntries = MAX_DOC_WIDTH_ENTRIES,
    public readonly maxWork = MAX_DOC_PARSE_WORK,
    public readonly maxCmapDestBytes = MAX_DOC_CMAP_DEST_BYTES
  ) {}

  canParseFont(): boolean {
    return !this.exhausted && this.fontsCount < this.maxFonts && this.workUnits < this.maxWork;
  }

  recordFont(): boolean {
    if (!this.canParseFont()) return false;
    this.fontsCount++;
    this.workUnits++;
    return true;
  }

  remainingCmapEntries(): number {
    if (this.exhausted || this.workUnits >= this.maxWork) return 0;
    return Math.max(0, this.maxCmapEntries - this.cmapEntries);
  }

  chargeCmapWork(entries: number, destBytes: number): boolean {
    if (this.exhausted) return false;
    if (
      this.cmapEntries + entries > this.maxCmapEntries ||
      this.cmapDestBytes + destBytes > this.maxCmapDestBytes ||
      this.workUnits + entries + Math.ceil(destBytes / 16) > this.maxWork
    ) {
      this.exhausted = true;
      return false;
    }
    this.cmapEntries += entries;
    this.cmapDestBytes += destBytes;
    this.workUnits += entries + Math.ceil(destBytes / 16);
    return true;
  }

  remainingWidthEntries(): number {
    if (this.exhausted || this.workUnits >= this.maxWork) return 0;
    return Math.max(0, this.maxWidthEntries - this.widthEntries);
  }

  recordWidthEntries(n: number) {
    this.widthEntries += n;
    this.workUnits += n;
  }
}

class OutputBudget {
  used = 0;
  take(n: number): boolean {
    this.used += n;
    return this.used <= MAX_TOTAL_OUT;
  }
}

/**
 * Inflates zlib ("deflate") or raw deflate data. Returns whatever was produced before
 * an error (PDF streams often carry trailing bytes after the deflate end marker).
 */
export async function inflate(
  data: Uint8Array,
  format: "deflate" | "deflate-raw",
  maxOut = MAX_STREAM_OUT
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    const reader = ds.readable.getReader();
    writer.write(data as unknown as BufferSource).catch(() => {});
    writer.close().catch(() => {});
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxOut) {
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
    }
  } catch {
    // keep partial output
  }
  const out = new Uint8Array(Math.min(total, maxOut));
  let off = 0;
  for (const c of chunks) {
    if (off + c.byteLength > out.length) {
      out.set(c.subarray(0, out.length - off), off);
      break;
    }
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function latin1(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let s = "";
  const CHUNK = 0x8000;
  for (let i = start; i < end; i += CHUNK) {
    s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, Math.min(end, i + CHUNK))));
  }
  return s;
}

function latin1ToBytes(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/** Collapses whitespace per line, drops empty runs, caps length. */
export function normalizeExtractedText(text: string): string {
  return text
    .replace(/\u0000/g, "")
    .replace(/[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]/g, " ")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT_CHARS);
}

/**
 * True when the extracted text came out one glyph per line - the shape a font or encoding problem leaves behind.
 *
 * Measured file, 14 Dec 2026: 5,385 characters, one per line, mojibake from a font or encoding problem. Because the
 * text was not empty the document was never classified as unreadable: the rules read the glyphs as words and the AI
 * was handed the same soup. The threshold is deliberately extreme - hundreds of non-empty lines, nearly all of them
 * one or two characters - because a narrow table, a list of initials or a two-column export is not this shape, and a
 * document that really is laid out one character per line does not exist.
 */
export function isLineBreakArtifact(text: string): boolean {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length < 200) return false;
  const tiny = lines.filter((l) => l.trim().length <= 2).length;
  return tiny / lines.length >= 0.9;
}

/**
 * The same text with the per-glyph line breaks removed.
 *
 * A blank line is the only trace a space leaves in that stream: the extractor emits a space as its own glyph and then
 * starts a new line, so after normalization it is an empty line between two characters. So an empty line becomes the
 * space it was, and every other line break is dropped. This cannot recover a document whose spaces were never emitted
 * as glyphs - that text joins into one long token, carries no signal, and is classified as garbled instead.
 */
export function repairLineBreakArtifact(text: string): string {
  let out = "";
  let blanks = 0;
  let started = false;
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t) {
      blanks++;
      continue;
    }
    if (started && blanks > 0) out += " ";
    blanks = 0;
    out += t;
    started = true;
  }
  return out;
}

function meaningfulLength(text: string): number {
  // Whitespace, ASCII punctuation, Latin-1 symbols and general punctuation do not count.
  return text.replace(/[\s!-/:-@[-`{-~ -¿ -⁯]/g, "").length;
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

interface PdfObject {
  dict: string;
  stream?: Uint8Array;
}

type CMap = { map: Map<string, string>; byteLengths: number[] };

interface PdfFont {
  cmap: CMap | null;
  twoByte: boolean;
  /** Glyph widths in 1/1000 em by code; null when the font gives none. */
  widths: Map<number, number> | null;
  defaultWidth: number;
}

// WinAnsi bytes 0x80-0x9F that differ from Latin-1.
const WIN_ANSI: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†",
  0x87: "‡", 0x88: "ˆ", 0x89: "‰", 0x8a: "Š", 0x8b: "‹", 0x8c: "Œ",
  0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•",
  0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›",
  0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

function refOf(dict: string, key: string): number | null {
  const m = dict.match(new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`));
  return m ? Number(m[1]) : null;
}

/** Extracts a balanced `<< ... >>` value that follows `/key`. */
function inlineDictOf(dict: string, key: string): string | null {
  const idx = dict.search(new RegExp(`/${key}\\s*<<`));
  if (idx < 0) return null;
  let i = dict.indexOf("<<", idx);
  let depth = 0;
  const start = i;
  while (i < dict.length) {
    if (dict.startsWith("<<", i)) {
      depth++;
      i += 2;
    } else if (dict.startsWith(">>", i)) {
      depth--;
      i += 2;
      if (depth === 0) return dict.slice(start, i);
    } else {
      i++;
    }
  }
  return null;
}

function refsIn(text: string): number[] {
  const out: number[] = [];
  const re = /(\d+)\s+\d+\s+R/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(Number(m[1]));
  return out;
}

/** ASCII85 (Adobe) decoder: `z` shorthand, optional `<~`/`~>` delimiters, whitespace ignored. */
export function ascii85Decode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let tuple = 0;
  let count = 0;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 0x7e) break; // "~" ends the data
    if (c === 0x3c && data[i + 1] === 0x7e) { i++; continue; } // "<~" opener
    if (c <= 0x20) continue; // whitespace is not significant
    if (c === 0x7a) { // "z" is four zero bytes
      if (count !== 0) return new Uint8Array(0);
      out.push(0, 0, 0, 0);
      continue;
    }
    if (c < 0x21 || c > 0x75) return new Uint8Array(0); // outside "!".."u"
    tuple = tuple * 85 + (c - 33);
    if (++count === 5) {
      out.push(
        Math.floor(tuple / 16777216) % 256,
        Math.floor(tuple / 65536) % 256,
        Math.floor(tuple / 256) % 256,
        tuple % 256
      );
      tuple = 0;
      count = 0;
    }
  }
  // A partial final group is padded with "u" and drops the padding bytes it stands for.
  if (count === 1) return new Uint8Array(0);
  if (count > 1) {
    for (let i = count; i < 5; i++) tuple = tuple * 85 + 84;
    const bytes = [
      Math.floor(tuple / 16777216) % 256,
      Math.floor(tuple / 65536) % 256,
      Math.floor(tuple / 256) % 256,
      tuple % 256,
    ];
    out.push(...bytes.slice(0, count - 1));
  }
  return Uint8Array.from(out);
}

/** ASCIIHex decoder: hex digits, whitespace ignored, ">" ends the data. */
export function asciiHexDecode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let hi = -1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === 0x3e) break; // ">"
    let v: number;
    if (c >= 0x30 && c <= 0x39) v = c - 0x30;
    else if (c >= 0x41 && c <= 0x46) v = c - 0x41 + 10;
    else if (c >= 0x61 && c <= 0x66) v = c - 0x61 + 10;
    else continue; // whitespace
    if (hi < 0) hi = v;
    else { out.push(hi * 16 + v); hi = -1; }
  }
  if (hi >= 0) out.push(hi * 16); // odd trailing digit is padded with 0
  return Uint8Array.from(out);
}

/**
 * Decodes a stream by applying its /Filter chain in order.
 *
 * Producers chain filters: reportlab writes content streams as
 * `[ /ASCII85Decode /FlateDecode ]`, and every "Save to PDF" / print path has
 * its own preference. Handling only a lone /FlateDecode left those content
 * streams undecoded, so a text-extractable PDF came back as no_text.
 */
async function decodeStream(dict: string, raw: Uint8Array, budget: OutputBudget): Promise<Uint8Array | null> {
  const filterMatch = dict.match(/\/Filter\s*(\[[^\]]*\]|\/\w+)/);
  const filters = filterMatch ? filterMatch[1].match(/\/\w+/g) || [] : [];
  if (filters.length === 0) return raw;
  // PNG predictors (rare in content streams) are not supported.
  if (/\/Predictor\s+(1[0-5])/.test(dict)) return null;
  let current = raw;
  for (const filter of filters) {
    if (filter === "/FlateDecode" || filter === "/Fl") {
      const out = await inflate(current, "deflate");
      if (!budget.take(out.byteLength)) return null;
      current = out;
    } else if (filter === "/ASCII85Decode" || filter === "/A85") {
      current = ascii85Decode(current);
    } else if (filter === "/ASCIIHexDecode" || filter === "/AHx") {
      current = asciiHexDecode(current);
    } else {
      return null; // images (DCT/JPX/CCITT) and anything else are skipped
    }
    if (current.length === 0) return null;
  }
  return current;
}

function parseObjects(bin: string, bytes: Uint8Array): Map<number, { dict: string; streamRaw?: Uint8Array }> {
  const objects = new Map<number, { dict: string; streamRaw?: Uint8Array }>();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m: RegExpExecArray | null;
  let count = 0;
  while ((m = re.exec(bin)) && count++ < MAX_OBJECTS) {
    const num = Number(m[1]);
    const bodyStart = m.index + m[0].length;
    const endObj = bin.indexOf("endobj", bodyStart);
    const nextObj = bin.slice(bodyStart, endObj < 0 ? undefined : endObj);
    const streamKw = nextObj.search(/\bstream(\r\n|\n|\r)/);
    if (streamKw >= 0) {
      const dict = nextObj.slice(0, streamKw);
      const eol = nextObj.slice(streamKw).match(/^stream(\r\n|\n|\r)/)![0].length;
      let dataStart = bodyStart + streamKw + eol;
      const lenMatch = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
      let dataEnd = -1;
      if (lenMatch) {
        const candidate = dataStart + Number(lenMatch[1]);
        if (candidate <= bin.length && /^\s*endstream/.test(bin.slice(candidate, candidate + 20))) dataEnd = candidate;
      }
      if (dataEnd < 0) {
        dataEnd = bin.indexOf("endstream", dataStart);
        if (dataEnd < 0) continue;
        while (dataEnd > dataStart && (bin[dataEnd - 1] === "\n" || bin[dataEnd - 1] === "\r")) dataEnd--;
      }
      objects.set(num, { dict, streamRaw: bytes.subarray(dataStart, dataEnd) });
      re.lastIndex = dataEnd;
    } else {
      objects.set(num, { dict: nextObj });
      if (endObj > 0) re.lastIndex = endObj;
    }
  }
  return objects;
}

async function resolveObjects(bin: string, bytes: Uint8Array, budget: OutputBudget, maxStreams = MAX_DECODED_STREAMS): Promise<Map<number, PdfObject>> {
  const parsed = parseObjects(bin, bytes);
  const out = new Map<number, PdfObject>();
  let decodedStreams = 0;
  for (const [num, o] of Array.from(parsed)) {
    if (!o.streamRaw) {
      out.set(num, { dict: o.dict });
      continue;
    }
    if (decodedStreams >= maxStreams) {
      out.set(num, { dict: o.dict });
      continue;
    }
    decodedStreams++;
    const decoded = await decodeStream(o.dict, o.streamRaw, budget);
    out.set(num, { dict: o.dict, stream: decoded ?? undefined });
  }
  // Compressed object streams (PDF 1.5+): fonts and pages often live here.
  for (const [, o] of Array.from(out)) {
    if (!/\/Type\s*\/ObjStm/.test(o.dict) || !o.stream) continue;
    const n = Number(o.dict.match(/\/N\s+(\d+)/)?.[1] ?? 0);
    const first = Number(o.dict.match(/\/First\s+(\d+)/)?.[1] ?? 0);
    const text = latin1(o.stream);
    const header = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < n && i * 2 + 1 < header.length; i++) {
      const objNum = header[i * 2];
      const start = first + header[i * 2 + 1];
      const end = i + 1 < n ? first + header[(i + 1) * 2 + 1] : text.length;
      if (!out.has(objNum)) out.set(objNum, { dict: text.slice(start, end) });
    }
  }
  return out;
}

function hexToBytesStr(hex: string): string {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  const padded = clean.length % 2 ? clean + "0" : clean;
  let s = "";
  for (let i = 0; i < padded.length; i += 2) s += String.fromCharCode(parseInt(padded.slice(i, i + 2), 16));
  return s;
}

function utf16beToString(bytesStr: string): string {
  let s = "";
  for (let i = 0; i + 1 < bytesStr.length; i += 2) {
    s += String.fromCharCode((bytesStr.charCodeAt(i) << 8) | bytesStr.charCodeAt(i + 1));
  }
  return s;
}

function incrementBytes(bytesStr: string, by: number): string {
  const arr = Array.from(bytesStr, (c) => c.charCodeAt(0));
  let carry = by;
  for (let i = arr.length - 1; i >= 0 && carry > 0; i--) {
    const v = arr[i] + carry;
    arr[i] = v & 0xff;
    carry = v >> 8;
  }
  return String.fromCharCode(...arr);
}

/** Parses a ToUnicode CMap (bfchar / bfrange / codespacerange). */
export function parseToUnicodeCMap(
  src: string,
  maxEntries = MAX_CMAP_ENTRIES,
  budget?: DocParseBudget
): CMap {
  const allowed = budget ? Math.min(maxEntries, budget.remainingCmapEntries()) : maxEntries;
  const map = new Map<string, string>();
  const byteLengths = new Set<number>();
  if (allowed <= 0) return { map, byteLengths: [] };

  let totalEntries = 0;
  for (const block of Array.from(src.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g))) {
    for (const h of Array.from(block[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<[0-9a-fA-F\s]+>/g))) {
      byteLengths.add(Math.max(1, Math.ceil(h[1].replace(/\s/g, "").length / 2)));
    }
  }
  for (const block of Array.from(src.matchAll(/beginbfchar([\s\S]*?)endbfchar/g))) {
    if (totalEntries >= allowed) break;
    for (const p of Array.from(block[1].matchAll(/<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]*)>/g))) {
      if (totalEntries >= allowed) break;
      const srcHexClean = p[1].replace(/\s/g, "");
      const dstHexClean = p[2].replace(/\s/g, "");
      const srcByteLen = Math.ceil(srcHexClean.length / 2);
      const dstByteLen = Math.ceil(dstHexClean.length / 2);
      if (srcByteLen > MAX_CMAP_CODE_BYTES || dstByteLen > MAX_CMAP_DEST_BYTES) {
        if (budget) budget.exhausted = true;
        throw new CmapBudgetExhaustedError("bfchar code width exceeded");
      }
      if (budget && !budget.chargeCmapWork(1, dstByteLen)) {
        throw new CmapBudgetExhaustedError("bfchar budget exhausted");
      }
      totalEntries++;
      const src2 = hexToBytesStr(p[1]);
      map.set(src2, utf16beToString(hexToBytesStr(p[2])));
      byteLengths.add(src2.length);
    }
  }
  for (const block of Array.from(src.matchAll(/beginbfrange([\s\S]*?)endbfrange/g))) {
    if (totalEntries >= allowed) break;
    const re = /<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>\s*(?:<([0-9a-fA-F\s]*)>|\[([^\]]*)\])/g;
    for (const r of Array.from(block[1].matchAll(re))) {
      if (totalEntries >= allowed) break;
      const loHexClean = r[1].replace(/\s/g, "");
      const hiHexClean = r[2].replace(/\s/g, "");
      const loByteLen = Math.ceil(loHexClean.length / 2);
      const hiByteLen = Math.ceil(hiHexClean.length / 2);
      if (loByteLen > MAX_CMAP_CODE_BYTES || hiByteLen > MAX_CMAP_CODE_BYTES || loByteLen === 0) {
        if (budget) budget.exhausted = true;
        throw new CmapBudgetExhaustedError("bfrange source code width exceeded");
      }
      const loN = parseInt(loHexClean, 16);
      const hiN = parseInt(hiHexClean, 16);
      const span = Math.min(hiN - loN, 0xffff);
      if (!(span >= 0)) continue;

      const lo = hexToBytesStr(r[1]);
      byteLengths.add(lo.length);

      if (r[3] !== undefined) {
        const dstHexClean = r[3].replace(/\s/g, "");
        const dstByteLen = Math.ceil(dstHexClean.length / 2);
        if (dstByteLen > MAX_CMAP_DEST_BYTES) {
          if (budget) budget.exhausted = true;
          throw new CmapBudgetExhaustedError("bfrange destination code width exceeded");
        }
        const numEntries = Math.min(span + 1, allowed - totalEntries);
        const projectedBytes = numEntries * dstByteLen;
        if (budget && !budget.chargeCmapWork(numEntries, projectedBytes)) {
          throw new CmapBudgetExhaustedError("bfrange budget exhausted");
        }
        const dst = hexToBytesStr(r[3]);
        for (let k = 0; k < numEntries; k++) {
          totalEntries++;
          map.set(incrementBytes(lo, k), utf16beToString(incrementBytes(dst, k)));
        }
      } else if (r[4] !== undefined) {
        const rawMatches = Array.from(r[4].matchAll(/<([0-9a-fA-F\s]*)>/g));
        const numEntries = Math.min(span + 1, rawMatches.length, allowed - totalEntries);
        let projectedBytes = 0;
        for (let k = 0; k < numEntries; k++) {
          const dHexClean = rawMatches[k][1].replace(/\s/g, "");
          const dByteLen = Math.ceil(dHexClean.length / 2);
          if (dByteLen > MAX_CMAP_DEST_BYTES) {
            if (budget) budget.exhausted = true;
            throw new CmapBudgetExhaustedError("bfrange array destination code width exceeded");
          }
          projectedBytes += dByteLen;
        }
        if (budget && !budget.chargeCmapWork(numEntries, projectedBytes)) {
          throw new CmapBudgetExhaustedError("bfrange array budget exhausted");
        }
        for (let k = 0; k < numEntries; k++) {
          totalEntries++;
          map.set(incrementBytes(lo, k), utf16beToString(hexToBytesStr(rawMatches[k][1])));
        }
      }
    }
  }
  return { map, byteLengths: Array.from(byteLengths).sort((a, b) => b - a) };
}

function decodeWithFont(raw: string, font: PdfFont | undefined): string {
  if (font?.cmap && font.cmap.map.size > 0) {
    const { map, byteLengths } = font.cmap;
    const lengths = byteLengths.length > 0 ? byteLengths : [font.twoByte ? 2 : 1];
    let out = "";
    let i = 0;
    while (i < raw.length) {
      let matched = false;
      for (const len of lengths) {
        const code = raw.slice(i, i + len);
        const u = map.get(code);
        if (u !== undefined) {
          out += u;
          i += len;
          matched = true;
          break;
        }
      }
      if (!matched) i += lengths[lengths.length - 1];
    }
    return out;
  }
  if (font?.twoByte) return ""; // CID font without ToUnicode: codes are glyph ids, not text
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    out += WIN_ANSI[c] ?? (c >= 0x20 || c === 0x09 ? String.fromCharCode(c) : " ");
  }
  return out;
}

type Token = { t: "num"; v: number } | { t: "str"; v: string } | { t: "name"; v: string } | { t: "op"; v: string } | { t: "arr"; v: Token[] };

/** Tokenizes a content stream (strings decoded to raw byte strings). */
function tokenize(src: string): Token[] {
  const result: Token[] = [];
  let i = 0;
  const n = src.length;
  const stack: Token[][] = [];
  const emit = (tok: Token): void => {
    if (stack.length > 0) stack[stack.length - 1].push(tok);
    else result.push(tok);
  };
  while (i < n) {
    const c = src[i];
    if (c === "%") {
      while (i < n && src[i] !== "\n" && src[i] !== "\r") i++;
    } else if (/\s/.test(c)) {
      i++;
    } else if (c === "(") {
      let depth = 1;
      let s = "";
      i++;
      while (i < n && depth > 0) {
        const ch = src[i];
        if (ch === "\\") {
          const nx = src[i + 1];
          if (nx === undefined) break;
          if (/[0-7]/.test(nx)) {
            let oct = nx;
            if (/[0-7]/.test(src[i + 2] || "")) oct += src[i + 2];
            if (oct.length === 2 && /[0-7]/.test(src[i + 3] || "")) oct += src[i + 3];
            s += String.fromCharCode(parseInt(oct, 8) & 0xff);
            i += 1 + oct.length;
            continue;
          }
          const esc: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
          if (nx === "\r") {
            i += src[i + 2] === "\n" ? 3 : 2;
            continue;
          }
          if (nx === "\n") {
            i += 2;
            continue;
          }
          s += esc[nx] ?? nx;
          i += 2;
          continue;
        }
        if (ch === "(") depth++;
        else if (ch === ")") {
          depth--;
          if (depth === 0) {
            i++;
            break;
          }
        }
        s += ch;
        i++;
      }
      emit({ t: "str", v: s });
    } else if (c === "<" && src[i + 1] === "<") {
      // inline dictionary (e.g. BDC properties): skip balanced
      let depth = 0;
      while (i < n) {
        if (src.startsWith("<<", i)) {
          depth++;
          i += 2;
        } else if (src.startsWith(">>", i)) {
          depth--;
          i += 2;
          if (depth === 0) break;
        } else i++;
      }
    } else if (c === "<") {
      const end = src.indexOf(">", i);
      const hex = src.slice(i + 1, end < 0 ? n : end);
      i = end < 0 ? n : end + 1;
      emit({ t: "str", v: hexToBytesStr(hex) });
    } else if (c === "[") {
      stack.push([]);
      i++;
    } else if (c === "]") {
      const arr = stack.pop() || [];
      i++;
      emit({ t: "arr", v: arr });
    } else if (c === "/") {
      let j = i + 1;
      while (j < n && !/[\s/[\]()<>{}%]/.test(src[j])) j++;
      emit({ t: "name", v: src.slice(i + 1, j) });
      i = j;
    } else if (/[0-9+\-.]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9.]/.test(src[j])) j++;
      emit({ t: "num", v: Number(src.slice(i, j)) || 0 });
      i = j;
    } else {
      let j = i;
      while (j < n && !/[\s/[\]()<>{}%]/.test(src[j])) j++;
      if (j === i) j = i + 1;
      const word = src.slice(i, j);
      i = j;
      if (word === "BI") {
        // inline image: skip to EI
        const ei = src.indexOf("EI", i);
        i = ei < 0 ? n : ei + 2;
        continue;
      }
      emit({ t: "op", v: word });
    }
  }
  // Unclosed arrays at end of stream are dropped.
  return result;
}

/**
 * A gap inside a TJ array is a word gap when the pen moves right by at least this much, in thousandths of an em.
 *
 * Owner report 16 Dec, measured on the two live documents. The bullet bodies of the careermonke resume came out with
 * their words fused ("StandardizedmodularUIdesignsystemsutilizingReactandTailwindCSS") while the skills lines came out
 * clean. Both are one TJ array per line; the difference is the font. Those bullets are Noto Sans Bold, whose word gap
 * the producer wrote as -172 to -198, and the threshold here was 200 - so every gap in the bold runs was read as
 * kerning and no space was inserted. Noto Sans Regular in the same document writes -260, which passed.
 *
 * Measured across both documents: the smallest offset the producer used for a word is 172, and there is no offset at
 * all between 0 and 172 in either file - every other small number is a positive tightening or a zero. Kerning pairs in
 * the fonts a resume is set in sit under 110. 130 is inside that empty band, with room on both sides rather than a
 * value chosen to just fit these two files: a document whose word gaps are slightly narrower than this one's still
 * gets its spaces, and a document that kerns tightly still does not get spaces inside words.
 *
 * The offset is in thousandths of an em, so this needs no font size and no font metrics - which matters here because
 * both documents embed subset Type0 fonts with no usable /Widths, so there is no space advance to compare against.
 */
const TJ_WORD_GAP = 130;

/** Extracts text from one content stream given its font resources. */
export function extractTextFromContentStream(src: string, fonts: Map<string, PdfFont>): string {
  let out = "";
  let font: PdfFont | undefined;
  let fontSize = 10;
  let lastY: number | null = null;
  // Width of text shown since the current line origin (Td/TD/Tm/T* reset it).
  let shownSinceOrigin = 0;
  const operands: Token[] = [];
  const emitText = (raw: string) => {
    out += decodeWithFont(raw, font);
    shownSinceOrigin += advanceOf(raw, font, fontSize);
  };
  const newline = () => {
    if (out && !out.endsWith("\n")) out += "\n";
  };
  const space = () => {
    if (out && !/[\s]$/.test(out)) out += " ";
  };
  for (const tok of tokenize(src)) {
    if (tok.t !== "op") {
      operands.push(tok);
      if (operands.length > 64) operands.shift();
      continue;
    }
    const op = tok.v;
    const nums = operands.filter((o): o is { t: "num"; v: number } => o.t === "num").map((o) => o.v);
    switch (op) {
      case "Tf": {
        const name = [...operands].reverse().find((o) => o.t === "name");
        font = name ? fonts.get((name as { v: string }).v) : undefined;
        const size = nums[nums.length - 1];
        if (size !== undefined && size !== 0) fontSize = Math.abs(size);
        break;
      }
      case "Tj":
      case "'":
      case '"': {
        if (op !== "Tj") newline();
        const s = [...operands].reverse().find((o) => o.t === "str");
        if (s) emitText((s as { v: string }).v);
        break;
      }
      case "TJ": {
        const arr = [...operands].reverse().find((o) => o.t === "arr");
        if (arr && arr.t === "arr") {
          for (const el of arr.v) {
            if (el.t === "str") emitText(el.v);
            else if (el.t === "num") {
              if (-el.v >= TJ_WORD_GAP) space();
              shownSinceOrigin -= (el.v / 1000) * fontSize;
            }
          }
        }
        break;
      }
      case "Td":
      case "TD": {
        const [tx, ty] = nums.slice(-2);
        if (ty !== undefined && Math.abs(ty) > 0.5) newline();
        else if (tx !== undefined && tx - shownSinceOrigin > fontSize * 0.15) space();
        shownSinceOrigin = 0;
        break;
      }
      case "Tm": {
        const y = nums[nums.length - 1];
        if (y !== undefined) {
          if (lastY !== null && Math.abs(y - lastY) > 0.5) newline();
          else space();
          lastY = y;
        }
        shownSinceOrigin = 0;
        break;
      }
      case "T*":
        newline();
        shownSinceOrigin = 0;
        break;
      case "ET":
        space();
        break;
      default:
        break;
    }
    operands.length = 0;
  }
  return out;
}

/** Reads an array value that is either inline (`/Key [...]`) or an indirect reference. */
function arrayOf(objects: Map<number, PdfObject>, dict: string, key: string): string | null {
  const start = dict.search(new RegExp(`/${key}\\s*\\[`));
  if (start >= 0) {
    let i = dict.indexOf("[", start);
    let depth = 0;
    const from = i;
    for (; i < dict.length; i++) {
      if (dict[i] === "[") depth++;
      else if (dict[i] === "]" && --depth === 0) return dict.slice(from + 1, i);
    }
    return null;
  }
  const ref = refOf(dict, key);
  if (ref === null) return null;
  const body = (objects.get(ref)?.dict || "").trim();
  return body.startsWith("[") ? body.slice(1, body.lastIndexOf("]")) : null;
}

function fontWidths(
  objects: Map<number, PdfObject>,
  dict: string,
  twoByte: boolean,
  maxWidths = MAX_WIDTHS_ENTRIES,
  budget?: DocParseBudget
): { widths: Map<number, number> | null; defaultWidth: number } {
  const allowed = budget ? Math.min(maxWidths, budget.remainingWidthEntries()) : maxWidths;
  if (allowed <= 0) return { widths: null, defaultWidth: 500 };
  const widths = new Map<number, number>();
  let totalW = 0;
  if (twoByte) {
    const desc = arrayOf(objects, dict, "DescendantFonts");
    const cidRef = desc ? refsIn(desc)[0] : undefined;
    const cid = cidRef !== undefined ? objects.get(cidRef)?.dict || "" : "";
    const dw = Number(cid.match(/\/DW\s+(\d+(?:\.\d+)?)/)?.[1] ?? 1000);
    const w = arrayOf(objects, cid, "W");
    if (w) {
      // Forms: `c [w1 w2 ...]` and `cFirst cLast w`.
      const re = /(\d+)\s*\[([^\]]*)\]|(\d+)\s+(\d+)\s+(\d+(?:\.\d+)?)/g;
      let m: RegExpExecArray | null;
      let guard = 0;
      while ((m = re.exec(w)) && guard++ < 70000 && totalW < allowed) {
        if (m[1] !== undefined) {
          const first = Number(m[1]);
          const parts = m[2].trim().split(/\s+/).filter(Boolean);
          for (let k = 0; k < parts.length; k++) {
            if (totalW++ >= allowed) break;
            widths.set(first + k, Number(parts[k]));
          }
        } else {
          const lo = Number(m[3]);
          const hi = Math.min(Number(m[4]), lo + 65535);
          for (let c = lo; c <= hi; c++) {
            if (totalW++ >= allowed) break;
            widths.set(c, Number(m[5]));
          }
        }
      }
    }
    if (budget) budget.recordWidthEntries(totalW);
    return { widths, defaultWidth: dw };
  }
  const first = Number(dict.match(/\/FirstChar\s+(\d+)/)?.[1] ?? NaN);
  const arr = arrayOf(objects, dict, "Widths");
  if (Number.isFinite(first) && arr) {
    const parts = arr.trim().split(/\s+/).filter(Boolean);
    for (let k = 0; k < parts.length && totalW < allowed; k++) {
      totalW++;
      widths.set(first + k, Number(parts[k]));
    }
    if (budget) budget.recordWidthEntries(totalW);
    return { widths, defaultWidth: 500 };
  }
  return { widths: null, defaultWidth: 500 };
}

/** Horizontal advance of a shown string in text-space units (ignores Tc/Tw/Tz). */
function advanceOf(raw: string, font: PdfFont | undefined, size: number): number {
  const step = font?.twoByte ? 2 : 1;
  let total = 0;
  for (let i = 0; i < raw.length; i += step) {
    const code = step === 2 ? (raw.charCodeAt(i) << 8) | (raw.charCodeAt(i + 1) || 0) : raw.charCodeAt(i);
    total += font?.widths ? font.widths.get(code) ?? font.defaultWidth : 500;
  }
  return (total / 1000) * size;
}

function fontFrom(
  objects: Map<number, PdfObject>,
  fontObjNum: number,
  cache: Map<number, PdfFont>,
  cmapCache: Map<number, CMap>,
  budget?: DocParseBudget
): PdfFont {
  const cached = cache.get(fontObjNum);
  if (cached) return cached;
  if (budget && !budget.recordFont()) {
    const fallback: PdfFont = { cmap: null, twoByte: false, widths: null, defaultWidth: 500 };
    cache.set(fontObjNum, fallback);
    return fallback;
  }
  const dict = objects.get(fontObjNum)?.dict || "";
  const twoByte = /\/Subtype\s*\/Type0/.test(dict);
  const tuRef = refOf(dict, "ToUnicode");
  let cmap: CMap | null = null;
  if (tuRef !== null) {
    const cachedCmap = cmapCache.get(tuRef);
    if (cachedCmap) {
      cmap = cachedCmap;
    } else {
      const s = objects.get(tuRef)?.stream;
      if (s) {
        cmap = parseToUnicodeCMap(latin1(s), MAX_CMAP_ENTRIES, budget);
        cmapCache.set(tuRef, cmap);
      }
    }
  }
  const { widths, defaultWidth } = fontWidths(objects, dict, twoByte, MAX_WIDTHS_ENTRIES, budget);
  const f: PdfFont = { cmap, twoByte, widths, defaultWidth };
  cache.set(fontObjNum, f);
  return f;
}

function fontsForResources(
  objects: Map<number, PdfObject>,
  resources: string,
  cache: Map<number, PdfFont>,
  cmapCache: Map<number, CMap>,
  budget?: DocParseBudget
): Map<string, PdfFont> {
  const fonts = new Map<string, PdfFont>();
  let fontDict = inlineDictOf(resources, "Font");
  if (!fontDict) {
    const ref = refOf(resources, "Font");
    if (ref !== null) fontDict = objects.get(ref)?.dict || null;
  }
  if (!fontDict) return fonts;
  for (const m of Array.from(fontDict.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g))) {
    if (budget && !budget.canParseFont()) break;
    fonts.set(m[1], fontFrom(objects, Number(m[2]), cache, cmapCache, budget));
  }
  return fonts;
}

function resourcesOf(objects: Map<number, PdfObject>, pageDict: string): string {
  let dict = pageDict;
  for (let depth = 0; depth < 12; depth++) {
    const inline = inlineDictOf(dict, "Resources");
    if (inline) return inline;
    const ref = refOf(dict, "Resources");
    if (ref !== null) return objects.get(ref)?.dict || "";
    const parent = refOf(dict, "Parent");
    if (parent === null) return "";
    dict = objects.get(parent)?.dict || "";
  }
  return "";
}

function pageOrder(objects: Map<number, PdfObject>, bin: string, maxPages = MAX_PARSED_PAGES): number[] {
  const rootMatches = Array.from(bin.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g));
  const pages: number[] = [];
  const seen = new Set<number>();
  const walk = (num: number, depth: number) => {
    if (seen.has(num) || depth > 32 || pages.length >= maxPages) return;
    seen.add(num);
    const dict = objects.get(num)?.dict || "";
    if (/\/Type\s*\/Pages\b/.test(dict)) {
      const kids = dict.match(/\/Kids\s*\[([^\]]*)\]/);
      for (const k of refsIn(kids ? kids[1] : "")) {
        walk(k, depth + 1);
        if (pages.length >= maxPages) break;
      }
    } else if (/\/Type\s*\/Page\b/.test(dict)) {
      pages.push(num);
    }
  };
  for (let i = rootMatches.length - 1; i >= 0 && pages.length === 0; i--) {
    const catalog = objects.get(Number(rootMatches[i][1]))?.dict || "";
    const pagesRef = refOf(catalog, "Pages");
    if (pagesRef !== null) walk(pagesRef, 0);
  }
  if (pages.length === 0) {
    for (const [num, o] of Array.from(objects)) {
      if (pages.length >= maxPages) break;
      if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push(num);
    }
  }
  return pages.slice(0, maxPages);
}

export async function extractPdfText(bytes: Uint8Array): Promise<ResumeTextResult> {
  try {
    const bin = latin1(bytes);
    if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(bin) || /\/Encrypt\s*<</.test(bin)) {
      return { text: "", failure: "parse_error" };
    }
    const budget = new OutputBudget();
    const docBudget = new DocParseBudget();
    const objects = await resolveObjects(bin, bytes, budget);
    const fontCache = new Map<number, PdfFont>();
    const cmapCache = new Map<number, CMap>();
    const parts: string[] = [];

    for (const pageNum of pageOrder(objects, bin)) {
      const pageDict = objects.get(pageNum)?.dict || "";
      const fonts = fontsForResources(objects, resourcesOf(objects, pageDict), fontCache, cmapCache, docBudget);
      const contentsArr = pageDict.match(/\/Contents\s*\[([^\]]*)\]/);
      const contentRefs = contentsArr ? refsIn(contentsArr[1]) : [refOf(pageDict, "Contents")].filter((x): x is number => x !== null);
      // Content arrays are one logical stream split in pieces.
      const src = contentRefs.map((r) => {
        const s = objects.get(r)?.stream;
        return s ? latin1(s) : "";
      }).join("\n");
      parts.push(extractTextFromContentStream(src, fonts));

      // Text inside Form XObjects referenced by the page (one level).
      const resources = resourcesOf(objects, pageDict);
      let xo = inlineDictOf(resources, "XObject");
      if (!xo) {
        const ref = refOf(resources, "XObject");
        if (ref !== null) xo = objects.get(ref)?.dict || null;
      }
      if (xo) {
        for (const m of Array.from(xo.matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g))) {
          const form = objects.get(Number(m[2]));
          if (!form?.stream || !/\/Subtype\s*\/Form/.test(form.dict)) continue;
          if (!new RegExp(`/${m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+Do\\b`).test(src)) continue;
          const formRes = inlineDictOf(form.dict, "Resources") || (refOf(form.dict, "Resources") !== null ? objects.get(refOf(form.dict, "Resources")!)?.dict || "" : "");
          const formFonts = formRes ? fontsForResources(objects, formRes, fontCache, cmapCache, docBudget) : fonts;
          parts.push(extractTextFromContentStream(latin1(form.stream), formFonts));
        }
      }
      parts.push("\n");
    }

    const text = normalizeExtractedText(parts.join("\n"));
    if (meaningfulLength(text) >= MIN_TEXT_CHARS) return { text, failure: null };
    const hasImages = Array.from(objects.values()).some((o) => /\/Subtype\s*\/Image/.test(o.dict));
    return { text: "", failure: hasImages ? "scanned_pdf" : "no_text" };
  } catch {
    return { text: "", failure: "parse_error" };
  }
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8);
}
function u32(b: Uint8Array, o: number): number {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000;
}

/** Reads one entry from a ZIP archive via its central directory. */
export async function readZipEntry(bytes: Uint8Array, name: string): Promise<Uint8Array | null> {
  const minEocd = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= minEocd; i--) {
    if (u32(bytes, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const entries = u16(bytes, eocd + 10);
  let p = u32(bytes, eocd + 16);
  for (let e = 0; e < entries && p + 46 <= bytes.length; e++) {
    if (u32(bytes, p) !== 0x02014b50) return null;
    const method = u16(bytes, p + 10);
    const compSize = u32(bytes, p + 20);
    const nameLen = u16(bytes, p + 28);
    const extraLen = u16(bytes, p + 30);
    const commentLen = u16(bytes, p + 32);
    const localOff = u32(bytes, p + 42);
    const entryName = latin1(bytes, p + 46, p + 46 + nameLen);
    if (entryName === name) {
      if (u32(bytes, localOff) !== 0x04034b50) return null;
      const dataStart = localOff + 30 + u16(bytes, localOff + 26) + u16(bytes, localOff + 28);
      const data = bytes.subarray(dataStart, Math.min(bytes.length, dataStart + compSize));
      if (method === 0) return data;
      if (method === 8) return inflate(data, "deflate-raw");
      return null;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => safeCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function safeCodePoint(n: number): string {
  try {
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
  } catch {
    return "";
  }
}

export function docxXmlToText(xml: string): string {
  const text = xml
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(?:br|cr)\b[^>]*\/>/g, "\n")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");
  return decodeXmlEntities(text);
}

export async function extractDocxText(bytes: Uint8Array): Promise<ResumeTextResult> {
  try {
    if (!isValidDocxZip(bytes)) return { text: "", failure: "parse_error" };
    const entry = await readZipEntry(bytes, "word/document.xml");
    if (!entry || entry.byteLength === 0) return { text: "", failure: "parse_error" };
    const xml = new TextDecoder("utf-8").decode(entry);
    const text = normalizeExtractedText(docxXmlToText(xml));
    if (meaningfulLength(text) >= MIN_TEXT_CHARS) return { text, failure: null };
    return { text: "", failure: "no_text" };
  } catch {
    return { text: "", failure: "parse_error" };
  }
}

/** Entry point. Never throws. */
export async function extractResumeText(bytes: Uint8Array, kind: "pdf" | "docx"): Promise<ResumeTextResult> {
  return kind === "pdf" ? extractPdfText(bytes) : extractDocxText(bytes);
}

/** Test helper: latin1 string -> bytes. */
export const _latin1ToBytes = latin1ToBytes;
