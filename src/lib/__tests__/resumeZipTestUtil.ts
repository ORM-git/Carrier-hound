/** Test-only: builds a ZIP with stored (uncompressed) entries and a correct central directory. */
const enc = (s: string) => new TextEncoder().encode(s);
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const le32 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];

export function buildStoredZip(files: { name: string; data: string }[], opts: { comment?: string } = {}): Uint8Array {
  const out: number[] = [];
  const cd: number[] = [];
  for (const f of files) {
    const name = Array.from(enc(f.name));
    const data = Array.from(enc(f.data));
    const offset = out.length;
    out.push(...le32(0x04034b50), ...le16(20), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(data.length), ...le32(data.length), ...le16(name.length), ...le16(0), ...name, ...data);
    cd.push(...le32(0x02014b50), ...le16(20), ...le16(20), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(data.length), ...le32(data.length), ...le16(name.length), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(offset), ...name);
  }
  const cdOffset = out.length;
  const comment = Array.from(enc(opts.comment ?? ""));
  out.push(...cd, ...le32(0x06054b50), ...le16(0), ...le16(0), ...le16(files.length), ...le16(files.length), ...le32(cd.length), ...le32(cdOffset), ...le16(comment.length), ...comment);
  return new Uint8Array(out);
}

export const MINIMAL_DOCX = () => buildStoredZip([{ name: "[Content_Types].xml", data: "<Types/>" }, { name: "word/document.xml", data: "<w:document><w:p>Jane</w:p></w:document>" }]);

/** Test-only: a ZIP whose entries are raw-deflated, with the declared uncompressed size overridable (to model a bomb). */
export function buildDeflatedZip(files: { name: string; data: Uint8Array; declaredSize?: number }[]): Uint8Array {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { deflateRawSync } = require("node:zlib") as typeof import("node:zlib");
  const out: number[] = [];
  const cd: number[] = [];
  const push = (a: number[], b: ArrayLike<number>) => { for (let i = 0; i < b.length; i++) a.push(b[i]); };
  for (const f of files) {
    const name = Array.from(enc(f.name));
    const comp = deflateRawSync(f.data);
    const declared = f.declaredSize ?? f.data.length;
    const offset = out.length;
    push(out, [...le32(0x04034b50), ...le16(20), ...le16(0), ...le16(8), ...le16(0), ...le16(0), ...le32(0), ...le32(comp.length), ...le32(declared), ...le16(name.length), ...le16(0), ...name]);
    push(out, comp);
    push(cd, [...le32(0x02014b50), ...le16(20), ...le16(20), ...le16(0), ...le16(8), ...le16(0), ...le16(0), ...le32(0), ...le32(comp.length), ...le32(declared), ...le16(name.length), ...le16(0), ...le16(0), ...le16(0), ...le16(0), ...le32(0), ...le32(offset), ...name]);
  }
  const cdOffset = out.length;
  push(out, cd);
  push(out, [...le32(0x06054b50), ...le16(0), ...le16(0), ...le16(files.length), ...le16(files.length), ...le32(cd.length), ...le32(cdOffset), ...le16(0)]);
  return new Uint8Array(out);
}
