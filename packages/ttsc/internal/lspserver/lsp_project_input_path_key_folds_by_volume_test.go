//go:build !windows

package lspserver

import (
  "slices"
  "testing"
)

// TestLSPProjectInputPathKeyFoldsByVolume verifies that two spellings share a
// key exactly where their volume ignores the letter case (samchon/ttsc#3711).
//
// A Mac can mount volumes of both kinds. Folding everywhere would merge two
// files of a case-sensitive volume, and folding nowhere loses the change of a
// declared input whose stored name has another letter case.
//
//  1. Author a volume that ignores the case, a sensitive one below it and one
//     that ignores it again.
//  2. Take the keys of existing and missing names on each, of a relative path
//     and of a system whose names always differ.
//  3. Require one question for each existing folder and none below a missing one.
//
// @evidence contracts/testing.md#behavioral-verification The key function of the POSIX builds answers for authored volumes.
// @evidence contracts/testing.md#independent-expectations Each expected key is written out, and the authored volumes say which names are one file.
// @evidence contracts/testing.md#distinguishing-cases Both kinds of volume, a change between them, a missing folder, a relative path and a system without the question differ in one property each.
// @evidence contracts/testing.md#execution-ownership The volumes are functions of the test, so no disk is read. TestLSPProjectInputsMeetChangesInAnotherLetterCase asks the system.
func TestLSPProjectInputPathKeyFoldsByVolume(t *testing.T) {
  var asked []string
  volumes := func(directory string) (ignored, known bool) {
    asked = append(asked, directory)
    answer, exists := map[string]bool{"/": true, "/Data": true, "/Data/Exact": false, "/Data/Exact/Loose": true}[directory]
    return answer, exists
  }
  for _, row := range []struct {
    key, want string
    asked     []string
  }{
    {"/", "/", []string{"/"}},
    {"/Data/Rules.json", "/data/rules.json", []string{"/", "/Data"}},
    {"/Data/Exact/Rules.json", "/data/exact/Rules.json", []string{"/", "/Data", "/Data/Exact"}},
    {"/Data/Exact/Loose/Rules.json", "/data/exact/Loose/rules.json", []string{"/", "/Data", "/Data/Exact", "/Data/Exact/Loose"}},
    {"/Data/Gone/Below/Rules.json", "/data/gone/below/rules.json", []string{"/", "/Data", "/Data/Gone"}},
    {"/Data/Exact/Gone/Below/Rules.json", "/data/exact/Gone/Below/Rules.json", []string{"/", "/Data", "/Data/Exact", "/Data/Exact/Gone"}},
    {"/Data/**/*.JSON", "/data/**/*.json", []string{"/", "/Data", "/Data/**"}},
    {"Data/Rules.json", "Data/Rules.json", nil},
  } {
    asked = nil
    if key := foldProjectInputPathKey(row.key, volumes); key != row.want || !slices.Equal(asked, row.asked) {
      t.Errorf("%s: key %s after %q, want %s after %q", row.key, key, asked, row.want, row.asked)
    }
    if key := foldProjectInputPathKey(row.key, nil); key != row.key {
      t.Errorf("%s: a system whose names differ by letter case answered %s", row.key, key)
    }
  }
}
