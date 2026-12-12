package driver

import (
  "strings"
  "testing"
)

// TestSourceMapStreamingVLQPreservesSegmentsAndRejectsOversized verifies the
// streaming VLQ encoder/decoder across multi-line mappings, dropped preamble
// segments, negative deltas, 1/4/5-field segments, and malformed inputs.
//
// Replacing slice-splitting and map/string-index VLQ helpers with fixed-size
// stack decoding and direct builder writes must preserve exact delta encodings
// and reject oversized or truncated VLQ segments.
//
//  1. Run shiftMappingSources on a multi-line mapping mixing dropped preamble lines, unshifted non-target sources, 1-field, 4-field, and 5-field segments, and negative deltas.
//  2. Decode the shifted mappings and assert every kept segment matches exact expected absolute coordinates.
//  3. Run remapSourcePositions on valid segments plus an oversized 6-field segment and a truncated VLQ segment to assert exact rejection.
//
// @evidence contracts/testing.md#behavioral-verification shiftMappingSources drops preamble segments, preserves non-target sources, recomputes deltas across 1/4/5-field segments, and remapSourcePositions rejects 6-field and truncated VLQ inputs.
// @evidence contracts/testing.md#independent-expectations Input segments are built from explicit integer tuples and decoded outputs are verified against literal expected absolute coordinates rather than re-running the shifted encoder.
// @evidence contracts/testing.md#distinguishing-cases Mixing dropped lines, unshifted secondary sources, 1/4/5-field segments, empty lines, oversized 6-field segments, and truncated continuation bytes exercises every streaming branch independently.
// @evidence contracts/testing.md#execution-ownership TestSourceMapStreamingVLQPreservesSegmentsAndRejectsOversized is a selectable native Go unit entry. It calls VLQ and source-map mapping helpers in-process on literal strings without filesystem or compiler access.
func TestSourceMapStreamingVLQPreservesSegmentsAndRejectsOversized(t *testing.T) {
  encodeSeg := func(vals ...int) string {
    var b strings.Builder
    for _, v := range vals {
      appendVLQValue(&b, v)
    }
    return b.String()
  }

  // Line 0: source 0 line 0 col 0 (inside 2-line preamble -> dropped),
  //         source 1 line 0 col 0 (non-target mask[1]=false -> kept at line 0).
  // Line 1: empty line.
  // Line 2: 1-field genCol=4; then 5-field source 0 line 5 col 2 name 3 -> shifted to line 3;
  //         then 4-field source 0 line 3 col 0 (negative delta -2 from 5) -> shifted to line 1.
  line0 := encodeSeg(0, 0, 0, 0) + "," + encodeSeg(6, 1, 0, 0)
  line2 := encodeSeg(4) + "," + encodeSeg(2, -1, 5, 2, 3) + "," + encodeSeg(5, 0, -2, -2)
  mappings := line0 + ";;" + line2

  rewritten, changed := shiftMappingSources(mappings, 2, []bool{true, false})
  if !changed {
    t.Fatal("expected shiftMappingSources to report changed=true")
  }
  lines := strings.Split(rewritten, ";")
  if len(lines) != 3 {
    t.Fatalf("expected 3 output lines, got %d (%q)", len(lines), rewritten)
  }
  if lines[1] != "" {
    t.Fatalf("expected empty middle line, got %q", lines[1])
  }

  type absSeg struct {
    fields  int
    genCol  int
    srcIdx  int
    srcLine int
    srcCol  int
    nameIdx int
  }
  var got []absSeg
  srcIdx, srcLine, srcCol, nameIdx := 0, 0, 0, 0
  for _, line := range lines {
    if line == "" {
      continue
    }
    genCol := 0
    for _, seg := range strings.Split(line, ",") {
      var vals [5]int
      n, ok := decodeVLQInto(seg, &vals)
      if !ok {
        t.Fatalf("failed to decode rewritten segment %q", seg)
      }
      genCol += vals[0]
      item := absSeg{fields: n, genCol: genCol}
      if n >= 4 {
        srcIdx += vals[1]
        srcLine += vals[2]
        srcCol += vals[3]
        item.srcIdx = srcIdx
        item.srcLine = srcLine
        item.srcCol = srcCol
      }
      if n >= 5 {
        nameIdx += vals[4]
        item.nameIdx = nameIdx
      }
      got = append(got, item)
    }
  }

  want := []absSeg{
    {fields: 4, genCol: 6, srcIdx: 1, srcLine: 0, srcCol: 0},
    {fields: 1, genCol: 4},
    {fields: 5, genCol: 6, srcIdx: 0, srcLine: 3, srcCol: 2, nameIdx: 3},
    {fields: 4, genCol: 11, srcIdx: 0, srcLine: 1, srcCol: 0},
  }
  if len(got) != len(want) {
    t.Fatalf("decoded %d segments %+v, want %d %+v", len(got), got, len(want), want)
  }
  for i := range want {
    if got[i] != want[i] {
      t.Fatalf("segment[%d] = %+v, want %+v", i, got[i], want[i])
    }
  }

  region := &authoredRegion{startLine: 0, startColumn: 0, endLine: 2, endColumn: 0}
  regions := []*authoredRegion{region, nil}
  remap := func(source, line, column int) (int, int, bool) {
    if source < 0 || source >= len(regions) || regions[source] == nil {
      return line, column, true
    }
    return regions[source].authoredPosition(line, column)
  }
  remapped, ok := remapSourcePositions(mappings, remap)
  if !ok || remapped != rewritten {
    t.Fatalf("remapSourcePositions ok=%v remapped=%q, want %q", ok, remapped, rewritten)
  }

  oversized := encodeSeg(0, 0, 0, 0, 0, 0)
  if _, ok := remapSourcePositions(oversized, remap); ok {
    t.Fatal("expected remapSourcePositions to reject 6-field VLQ segment")
  }
  if _, ok := remapSourcePositions("g", remap); ok {
    t.Fatal("expected remapSourcePositions to reject truncated continuation VLQ segment")
  }
}
