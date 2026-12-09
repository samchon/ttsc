import assert from "node:assert/strict";

import { StreamSequenceSearch } from "../../../../../packages/ttsc/src/compiler/internal/StreamSequenceSearch";

/**
 * Verifies a chunked stream search finds its patterns where a search of the
 * joined stream would, with work linear in the stream.
 *
 * A resident transform host's answer arrives in pipe chunks of any size, and
 * its frame may straddle them. Searching the whole buffered stream again on
 * every chunk costs the square of the output; each byte must be searched once
 * per pattern.
 *
 * 1. Find a marker and the newline after it at every split point of a two-chunk
 *    stream, ignoring a newline before the marker and a broken prefix.
 * 2. Find them in a 1 MiB stream fed in 5-byte chunks while examining at most the
 *    stream once per pattern plus the boundary windows.
 * 3. Ignore chunks after the last match.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production StreamSequenceSearch push, positions, found, bytes and examined, and compares positions and bytes with Buffer.indexOf and Buffer.concat over the joined stream.
 * @evidence contracts/testing.md#independent-expectations Expected positions come from Buffer.indexOf over the joined stream and the work bound from the stream length, chunk count and pattern lengths, not from the search's internals.
 * @evidence contracts/testing.md#distinguishing-cases Every split point, a decoy newline before the marker, a broken marker prefix at a boundary and a late duplicate marker separate a correct boundary search from one that misses, skips or rescans.
 * @evidence contracts/testing.md#execution-ownership The case is in-memory with no process, file or network.
 */
export function test_stream_sequence_search_finds_split_patterns_in_linear_work(): void {
  const marker = Buffer.from('{"ttscTransformServe":"nonce",');
  const newline = Buffer.from("\n");
  const small = Buffer.from(
    `out\n{"ttscTransformServe":"non{"ttscTransformServe":"nonce","status":0}\n`,
  );
  const expected = expectedPositions(small, marker);
  for (let split = 0; split <= small.length; ++split) {
    const search = new StreamSequenceSearch([marker, newline]);
    search.push(small.subarray(0, split));
    search.push(small.subarray(split));
    assert.equal(search.found, true, `split ${split}`);
    assert.deepEqual(search.positions, expected, `split ${split}`);
    assert.deepEqual(search.bytes(), small);
  }

  const large = Buffer.concat([
    Buffer.alloc(512 * 1024, "a"),
    marker,
    Buffer.alloc(512 * 1024, "b"),
    newline,
  ]);
  const size = 5;
  const search = new StreamSequenceSearch([marker, newline]);
  let chunks = 0;
  for (let at = 0; at < large.length; at += size, ++chunks)
    search.push(large.subarray(at, at + size));
  assert.equal(search.found, true);
  assert.deepEqual(search.positions, expectedPositions(large, marker));
  assert.deepEqual(search.bytes(), large);
  assert.ok(
    search.examined <= 2 * large.length + chunks * 2 * (marker.length - 1),
    `examined ${search.examined} bytes of a ${large.length}-byte stream`,
  );

  search.push(marker);
  assert.deepEqual(search.positions, expectedPositions(large, marker));
  assert.deepEqual(search.bytes(), large);
}

/** The marker's first position and the first newline after it. */
function expectedPositions(stream: Buffer, marker: Buffer): number[] {
  const at = stream.indexOf(marker);
  return [at, stream.indexOf(0x0a, at + marker.length)];
}
