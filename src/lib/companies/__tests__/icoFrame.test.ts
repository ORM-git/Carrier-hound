import { describe, expect, it } from "vitest";
import sharp from "sharp";
import { decodeIcoFrameToPng, getCleanImageMeta, getImageDimensions, pickLargestIcoFrame } from "../logoResolver";

/** Builds a real .ico container: ICONDIR + one entry per frame + the frame payloads. */
function buildIco(frames: { width: number; height: number; payload: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const entries = Buffer.alloc(16 * frames.length);
  let offset = 6 + 16 * frames.length;
  frames.forEach((f, i) => {
    const e = i * 16;
    entries.writeUInt8(f.width >= 256 ? 0 : f.width, e);
    entries.writeUInt8(f.height >= 256 ? 0 : f.height, e + 1);
    entries.writeUInt8(0, e + 2);
    entries.writeUInt8(0, e + 3);
    entries.writeUInt16LE(1, e + 4);
    entries.writeUInt16LE(32, e + 6);
    entries.writeUInt32LE(f.payload.length, e + 8);
    entries.writeUInt32LE(offset, e + 12);
    offset += f.payload.length;
  });
  return Buffer.concat([header, entries, ...frames.map((f) => f.payload)]);
}

async function png(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: { r: 20, g: 90, b: 160, alpha: 1 } } })
    .png()
    .toBuffer();
}

describe("ICO frames", () => {
  it("detects an .ico container and reports its largest frame, not its first", async () => {
    const small = await png(16, 16);
    const large = await png(96, 96);
    const ico = buildIco([
      { width: 16, height: 16, payload: small },
      { width: 96, height: 96, payload: large },
      { width: 32, height: 32, payload: await png(32, 32) },
    ]);

    expect(getImageDimensions(ico)?.type).toBe("ico");
    const frame = pickLargestIcoFrame(ico);
    expect(frame).not.toBeNull();
    expect(frame!.width).toBe(96);
    expect(frame!.height).toBe(96);
    expect(frame!.data.equals(large)).toBe(true);
  });

  it("converts the largest frame to PNG and measures the decoded pixels", async () => {
    const ico = buildIco([
      { width: 16, height: 16, payload: await png(16, 16) },
      { width: 128, height: 128, payload: await png(128, 128) },
    ]);
    const converted = await decodeIcoFrameToPng(ico);
    expect(converted).not.toBeNull();
    // Real PNG bytes, so the hosted key keeps a raster extension and no downstream code learns a new format.
    expect(converted!.buffer.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(getImageDimensions(converted!.buffer)?.type).toBe("png");
    expect(converted!.width).toBe(128);
    expect(converted!.height).toBe(128);
  });

  it("fails closed on a frame it cannot decode instead of hosting a blank image", async () => {
    // A DIB payload (what many old .ico files carry) is not a PNG and must be refused, not guessed at.
    const dib = Buffer.from([0x28, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00]);
    const ico = buildIco([{ width: 16, height: 16, payload: dib }]);
    expect(pickLargestIcoFrame(ico)).not.toBeNull();
    expect(await decodeIcoFrameToPng(ico)).toBeNull();
  });

  it("ignores frames whose bytes fall outside the buffer", async () => {
    const ico = buildIco([{ width: 64, height: 64, payload: await png(64, 64) }]);
    // Corrupt the single entry's byte count so the slice would run past the end.
    ico.writeUInt32LE(0xffffff, 6 + 8);
    expect(pickLargestIcoFrame(ico)).toBeNull();
  });

  it("leaves non-ICO buffers alone", () => {
    expect(pickLargestIcoFrame(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeNull();
    expect(pickLargestIcoFrame(Buffer.alloc(0))).toBeNull();
    const ico = Buffer.alloc(6);
    ico.writeUInt16LE(1, 2);
    expect(getCleanImageMeta("image/x-icon", Buffer.concat([ico, Buffer.alloc(10)]), "https://x/favicon.ico")).toBeNull();
  });
});
