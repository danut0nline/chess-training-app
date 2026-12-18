// @vitest-environment node
import { Readable } from 'node:stream';
import { createZstdDecompress, zstdCompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { stripZstdSkippableFrames } from '../zstd.ts';

const skippableFrame = (payload: Buffer): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(0x184d2a50, 0);
  head.writeUInt32LE(payload.length, 4);
  return Buffer.concat([head, payload]);
};

const collect = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

const decompress = (input: Buffer, byteByByte = false): Promise<Buffer> =>
  collect(
    Readable.from(byteByByte ? [...input].map(b => Buffer.from([b])) : [input])
      .pipe(stripZstdSkippableFrames())
      .pipe(createZstdDecompress()),
  );

describe('stripZstdSkippableFrames', () => {
  const real = zstdCompressSync(Buffer.from('hello world\n'));

  it('drops leading skippable frames before a real frame', async () => {
    const input = Buffer.concat([skippableFrame(Buffer.from('abcd')), real]);
    expect((await decompress(input)).toString()).toBe('hello world\n');
  });

  it('drops multiple skippable frames and handles chunk boundaries', async () => {
    const input = Buffer.concat([skippableFrame(Buffer.from('abcd')), skippableFrame(Buffer.alloc(3)), real]);
    expect((await decompress(input, true)).toString()).toBe('hello world\n');
  });

  it('passes streams without skippable frames through unchanged', async () => {
    expect((await decompress(real)).toString()).toBe('hello world\n');
  });
});
