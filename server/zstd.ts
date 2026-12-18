import { Transform } from 'node:stream';

const SKIPPABLE_MIN = 0x184d2a50;
const SKIPPABLE_MAX = 0x184d2a5f;

// Node's zstd decompressor does not skip zstd "skippable frames" (magic
// 0x184D2A50-0x184D2A5F), but the Lichess puzzle dump starts with one.
// This transform drops leading skippable frames before decompression.
export function stripZstdSkippableFrames(): Transform {
  let buffered = Buffer.alloc(0);
  let skipping = 0;
  let passthrough = false;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      if (passthrough) {
        callback(null, chunk);
        return;
      }
      buffered = Buffer.concat([buffered, chunk]);
      while (!passthrough) {
        if (skipping > 0) {
          const drop = Math.min(skipping, buffered.length);
          buffered = buffered.subarray(drop);
          skipping -= drop;
          if (skipping > 0) break;
        }
        if (buffered.length < 8) break;
        const magic = buffered.readUInt32LE(0);
        if (magic < SKIPPABLE_MIN || magic > SKIPPABLE_MAX) {
          passthrough = true;
          break;
        }
        skipping = buffered.readUInt32LE(4);
        buffered = buffered.subarray(8);
      }
      if (passthrough) {
        callback(null, buffered);
        buffered = Buffer.alloc(0);
      } else callback();
    },
    flush(callback) {
      if (buffered.length) this.push(buffered);
      callback();
    },
  });
}
