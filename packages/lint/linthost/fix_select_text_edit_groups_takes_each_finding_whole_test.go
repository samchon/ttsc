package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestSelectTextEditGroupsTakesEachFindingWhole verifies the edit selector
// applies a finding completely or not at all, because half of a multi-edit fix
// is invalid code such as `import type { type A }` (#605).
//
//  1. Offer findings that repeat, overlap, interleave or leave the source.
//  2. Require the exact edits that survive, in source order.
//  3. Offer a finding over the whole source and one small finding between each
//     two of its edits, for two source sizes.
//  4. Require all of them, with no allocation per finding: selection once sorted
//     every accepted edit again for each small finding.
//
// @evidence contracts/testing.md#behavioral-verification selectTextEditGroups returns the accepted edits of authored findings, and the allocation count of a selection stays the same for ten times the findings.
// @evidence contracts/testing.md#independent-expectations Every surviving edit list is written out here; the interleaved order follows from the positions the test assigns.
// @evidence contracts/testing.md#distinguishing-cases A repeated edit is benign while an overlap, a second insertion at one offset or an edit outside the source rejects its finding, and a finding behind a rejected one is still taken.
// @evidence contracts/testing.md#execution-ownership TestSelectTextEditGroupsTakesEachFindingWhole calls selectTextEditGroups in the Go unit process; it reads and writes no file.
func TestSelectTextEditGroupsTakesEachFindingWhole(t *testing.T) {
  for _, tc := range []struct {
    name   string
    groups [][]TextEdit
    want   []TextEdit
  }{
    {
      name:   "disjoint",
      groups: [][]TextEdit{{{2, 4, "A"}}, {{6, 8, "B"}, {12, 12, "C"}}},
      want:   []TextEdit{{2, 4, "A"}, {6, 8, "B"}, {12, 12, "C"}},
    },
    {
      name:   "repeated edit",
      groups: [][]TextEdit{{{2, 4, "A"}, {2, 4, "A"}, {6, 8, "B"}}},
      want:   []TextEdit{{2, 4, "A"}, {6, 8, "B"}},
    },
    {
      name:   "self overlap",
      groups: [][]TextEdit{{{2, 6, "A"}, {4, 9, "B"}}},
    },
    {
      name:   "one member overlaps an earlier finding",
      groups: [][]TextEdit{{{2, 4, "A"}}, {{3, 6, "B"}, {12, 12, "C"}}, {{12, 13, "D"}}},
      want:   []TextEdit{{2, 4, "A"}, {12, 13, "D"}},
    },
    {
      name:   "one member overlaps the next accepted edit",
      groups: [][]TextEdit{{{2, 4, "A"}, {10, 12, "B"}}, {{5, 6, "C"}, {8, 11, "D"}}, {{6, 7, "E"}}},
      want:   []TextEdit{{2, 4, "A"}, {6, 7, "E"}, {10, 12, "B"}},
    },
    {
      name:   "interleaved",
      groups: [][]TextEdit{{{1, 1, "A"}, {5, 6, "B"}, {9, 10, "C"}}, {{3, 3, "D"}, {7, 7, "E"}, {14, 15, "F"}}, {{8, 9, "G"}}},
      want:   []TextEdit{{1, 1, "A"}, {3, 3, "D"}, {5, 6, "B"}, {7, 7, "E"}, {8, 9, "G"}, {9, 10, "C"}, {14, 15, "F"}},
    },
    {
      name:   "listed backwards",
      groups: [][]TextEdit{{{12, 13, "C"}, {2, 4, "A"}}, {{6, 8, "B"}}},
      want:   []TextEdit{{2, 4, "A"}, {6, 8, "B"}, {12, 13, "C"}},
    },
    {
      name:   "insertions at one offset",
      groups: [][]TextEdit{{{2, 2, "A"}, {8, 8, "B"}}, {{4, 4, "C"}, {8, 8, "D"}}, {{8, 9, "E"}}, {{9, 9, "F"}}},
      want:   []TextEdit{{2, 2, "A"}, {8, 8, "B"}, {8, 9, "E"}, {9, 9, "F"}},
    },
    {
      name:   "edit another finding already made",
      groups: [][]TextEdit{{{2, 2, "A"}, {8, 9, "B"}}, {{4, 5, "C"}, {8, 9, "B"}}},
      want:   []TextEdit{{2, 2, "A"}, {8, 9, "B"}},
    },
    {
      name:   "outside the source",
      groups: [][]TextEdit{{{2, 4, "A"}, {19, 21, "B"}}, {{5, 4, "C"}}, {{-1, 0, "D"}}, {{19, 20, "E"}}},
      want:   []TextEdit{{19, 20, "E"}},
    },
  } {
    findings := make([]*Finding, 0, len(tc.groups))
    for _, group := range tc.groups {
      findings = append(findings, &Finding{Fix: group})
    }
    if got := selectTextEditGroups("01234567890123456789", findings, nil); !slices.Equal(got, tc.want) {
      t.Errorf("%s: selected %+v, want %+v", tc.name, got, tc.want)
    }
  }

  allocations := func(count int) float64 {
    source := strings.Repeat("0123", count)
    wide := &Finding{}
    findings := []*Finding{wide}
    for i := range count {
      wide.Fix = append(wide.Fix, TextEdit{Pos: 4 * i, End: 4*i + 1, Text: "A"})
      findings = append(findings, &Finding{Fix: []TextEdit{{Pos: 4*i + 2, End: 4*i + 3, Text: "B"}}})
    }
    var selected []TextEdit
    total := testing.AllocsPerRun(5, func() { selected = selectTextEditGroups(source, findings, nil) })
    if len(selected) != 2*count || !slices.IsSortedFunc(selected, compareTextEdits) {
      t.Fatalf("selected %d edits of %d in order", len(selected), 2*count)
    }
    return total
  }
  if few, many := allocations(100), allocations(1000); few != many {
    t.Fatalf("selecting ten times the findings allocated %v times instead of %v", many, few)
  }
}
