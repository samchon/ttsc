package lspserver

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestGlobSubjectsKeepTheLetterCaseOfEachFolder verifies that the folder of a
// changed file decides whether a glob may match it under another letter case.
//
// The names of a pattern below a wildcard do not exist, so they carry the answer
// of the nearest folder above them. That answer once folded the pattern alone,
// and a file of a folder that tells the letter case never matched (#3939).
//
//  1. Compare one pattern of a folder that ignores the letter case with files of
//     folders that ignore it, tell it and give no answer.
//  2. Compare the same names on two volumes, and a location without a folder.
//  3. Write one real file and match it by a pattern of another letter case.
//
// @evidence contracts/testing.md#behavioral-verification Each row gives the answer of the matcher for one pattern and one candidate, and the last step takes both from the real folder.
// @evidence contracts/testing.md#independent-expectations The rows hold literal answers. For the real file, the system tells by os.Stat whether both spellings open it.
// @evidence contracts/testing.md#distinguishing-cases The same spelling under a folder that tells the letter case fails if the pattern alone is folded, and the other spelling there fails if every name is folded. An unknown folder tells a lost change from a false one.
// @evidence contracts/testing.md#execution-ownership A Go unit of the package calls the product functions and writes one file below its own temporary folder.
func TestGlobSubjectsKeepTheLetterCaseOfEachFolder(t *testing.T) {
  subject := func(volume string, answer pathidentity.LetterCase, names ...string) projectInputGlobSubject {
    // The folder `docs` lies in a root that ignores the letter case.
    list := []pathidentity.Name{{Text: "docs", Case: pathidentity.CaseIgnored}}
    for _, name := range names {
      list = append(list, pathidentity.Name{Text: name, Case: answer})
    }
    return projectInputGlobSubjectOf(volume, list)
  }
  pattern := subject("C:", pathidentity.CaseIgnored, "**", "README.md")
  for _, row := range []struct {
    name      string
    candidate projectInputGlobSubject
    want      bool
  }{
    {"ignored, same spelling", subject("C:", pathidentity.CaseIgnored, "exact", "README.md"), true},
    {"ignored, other spelling", subject("C:", pathidentity.CaseIgnored, "exact", "readme.md"), true},
    {"told, same spelling", subject("C:", pathidentity.CaseTold, "exact", "README.md"), true},
    {"told, other spelling", subject("C:", pathidentity.CaseTold, "exact", "readme.md"), false},
    {"unknown, same spelling", subject("C:", pathidentity.CaseUnknown, "exact", "README.md"), true},
    {"unknown, other spelling", subject("C:", pathidentity.CaseUnknown, "exact", "readme.md"), true},
    {"other name", subject("C:", pathidentity.CaseUnknown, "exact", "guide.md"), false},
    {"volume in lower case", subject("c:", pathidentity.CaseTold, "exact", "README.md"), true},
    {"other volume", subject("D:", pathidentity.CaseIgnored, "exact", "README.md"), false},
    {"no folder", projectInputGlobSubject{}, false},
  } {
    if got := pattern.matches(row.candidate); got != row.want {
      t.Errorf("%s: matches = %t, want %t", row.name, got, row.want)
    }
  }

  root := t.TempDir()
  file := filepath.Join(root, "Guide.md")
  if err := os.WriteFile(file, nil, 0o600); err != nil {
    t.Fatal(err)
  }
  _, err := os.Stat(filepath.Join(root, "GUIDE.md"))
  probes := newProjectInputProbes()
  if got, want := probes.globMatches(filepath.Join(root, "**", "GUIDE.md"), file), err == nil; got != want {
    t.Errorf("a pattern of another letter case matches the file: %t, but the system opens it: %t", got, want)
  }
  if !probes.globMatches(filepath.Join(root, "**", "Guide.md"), file) {
    t.Error("a pattern of the same spelling does not match the file")
  }
}
