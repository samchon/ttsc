package pathidentity

import (
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "testing"
)

// TestKeysFollowTheLetterCaseOfEachFolder verifies that two spellings share a
// key exactly where the folder that holds the name ignores the letter case
// (samchon/ttsc#3711).
//
// A Mac can mount volumes of both kinds, and Windows holds a flag for each
// folder. Folding everywhere would merge two files of a folder that tells them
// apart, and folding nowhere loses the change of a declared input whose stored
// name has another letter case.
//
//  1. Author a tree with a folder that ignores the letter case, one that tells
//     it, one below that ignores it again, and one that gives no answer.
//  2. Take the keys of existing and missing names in each, of a pattern, of a
//     relative path, and on a system whose names always differ.
//  3. Require one question for each existing folder and none below a missing one.
//  4. On Windows, take the keys of shares and of extended paths.
//
// @evidence contracts/testing.md#behavioral-verification The walk of the product answers for authored folders, and its questions are recorded in order.
// @evidence contracts/testing.md#independent-expectations Each key is written out, and the authored folders say which names are one file.
// @evidence contracts/testing.md#distinguishing-cases Each kind of folder, a change between them, a missing folder below each, a failed question, a pattern, a relative path, a system without the question, and a capital that has no small letter of its own differ in one property each.
// @evidence contracts/testing.md#execution-ownership The folders are values of the test, so no disk is read and every system runs the table. TestKeysAgreeWithTheDisk asks the system.
func TestKeysFollowTheLetterCaseOfEachFolder(t *testing.T) {
  volume := filepath.VolumeName(t.TempDir())
  folders := map[string]LetterCase{
    "/":                  CaseIgnored,
    "/Data":              CaseIgnored,
    "/Data/Exact":        CaseTold,
    "/Data/Exact/Loose":  CaseIgnored,
    "/Data/Closed":       CaseUnknown,
    "/Data/Closed/Loose": CaseIgnored,
  }
  var asked []string
  ask := func(folder string) LetterCase {
    folder = filepath.ToSlash(strings.TrimPrefix(folder, volume))
    asked = append(asked, folder)
    if answer, exists := folders[folder]; exists {
      return answer
    }
    return CaseMissing
  }
  for _, row := range []struct {
    path, want string
    asked      []string
  }{
    {"/", "/", nil},
    {"/Data/Rules.json", "/data/rules.json", []string{"/", "/Data"}},
    {"/Data/../Data/Rules.json", "/data/rules.json", []string{"/", "/Data"}},
    {"/Data/Exact/Rules.json", "/data/exact/Rules.json", []string{"/", "/Data", "/Data/Exact"}},
    {"/Data/Exact/Loose/Rules.json", "/data/exact/Loose/rules.json", []string{"/", "/Data", "/Data/Exact", "/Data/Exact/Loose"}},
    {"/Data/Gone/Below/Rules.json", "/data/gone/below/rules.json", []string{"/", "/Data", "/Data/Gone"}},
    {"/Data/Exact/Gone/Below/Rules.json", "/data/exact/Gone/Below/Rules.json", []string{"/", "/Data", "/Data/Exact", "/Data/Exact/Gone"}},
    {"/Data/Closed/Rules.json", "/data/closed/Rules.json", []string{"/", "/Data", "/Data/Closed"}},
    {"/Data/Closed/Loose/Rules.json", "/data/closed/Loose/rules.json", []string{"/", "/Data", "/Data/Closed", "/Data/Closed/Loose"}},
    {"/Data/**/*.JSON", "/data/**/*.json", []string{"/", "/Data", "/Data/**"}},
    {"/Data/Ä.json", "/data/ä.json", []string{"/", "/Data"}},
    {"/Data/İ.json", "/data/İ.json", []string{"/", "/Data"}},
  } {
    path := volume + filepath.FromSlash(row.path)
    asked = nil
    if key := keyOf(path, ask); key != strings.ToLower(volume)+row.want || !slices.Equal(asked, row.asked) {
      t.Errorf("%s: key %s after %q, want %s after %q", row.path, key, asked, row.want, row.asked)
    }
    if key, want := keyOf(path, nil), filepath.ToSlash(filepath.Clean(path)); key != want {
      t.Errorf("%s: a system whose names differ by letter case answered %s", row.path, key)
    }
  }
  asked = nil
  if key := keyOf(filepath.FromSlash("Data/Rules.json"), ask); key != "Data/Rules.json" || asked != nil {
    t.Errorf("a relative path has the key %s after %q", key, asked)
  }

  if runtime.GOOS != "windows" {
    return
  }
  for _, row := range []struct{ path, ignored, told string }{
    {`\\SERVER\Share\Folder\File.json`, "//server/share/folder/file.json", "//server/share/Folder/File.json"},
    {`\\?\unc\SERVER\Share\Folder\File.json`, "//server/share/folder/file.json", "//server/share/Folder/File.json"},
    {`\\SERVER\Share`, "//server/share/", "//server/share/"},
    {`\\?\C:\Folder\File.json`, "c:/folder/file.json", "c:/Folder/File.json"},
    {`C:/Folder/File.json`, "c:/folder/file.json", "c:/Folder/File.json"},
  } {
    for answer, want := range map[LetterCase]string{CaseIgnored: row.ignored, CaseTold: row.told} {
      if key := keyOf(row.path, func(string) LetterCase { return answer }); key != want {
        t.Errorf("%s, answer %d: %s, want %s", row.path, answer, key, want)
      }
    }
  }
}

// TestNamesKeepTheAnswerOfTheirFolder verifies that each name of a path comes
// with the answer of the folder that holds it.
//
// A match must not lose a possible change, so it reads an unknown answer as the
// opposite of what a key does. Both need to see it.
//
//  1. Split a path through folders of each kind into a missing one.
//  2. Require the spelling of each name and the answer of its folder, and the
//     answer of the parent below the missing one.
//  3. Require that every name differs on a system without the question.
//
// @evidence contracts/testing.md#behavioral-verification The walk of the product returns the names and answers of an authored tree.
// @evidence contracts/testing.md#independent-expectations The names and answers are written out.
// @evidence contracts/testing.md#distinguishing-cases An unknown answer, a known one and a missing folder follow each other in one path.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit that reads no disk.
func TestNamesKeepTheAnswerOfTheirFolder(t *testing.T) {
  volume := filepath.VolumeName(t.TempDir())
  answers := []LetterCase{CaseTold, CaseUnknown, CaseIgnored, CaseMissing}
  path := volume + filepath.FromSlash("/One/Two/Three/Four/Five")
  got, names := namesOf(path, func(string) LetterCase {
    answer := answers[0]
    answers = answers[1:]
    return answer
  })
  want := []Name{{"One", CaseTold}, {"Two", CaseUnknown}, {"Three", CaseIgnored}, {"Four", CaseIgnored}, {"Five", CaseIgnored}}
  if got != volume || !slices.Equal(names, want) {
    t.Errorf("%s: %s %v, want %s %v", path, got, names, volume, want)
  }
  _, names = namesOf(path, nil)
  for _, name := range names {
    if name.Case != CaseTold {
      t.Errorf("without a question %s has the answer %d", name.Text, name.Case)
    }
  }
  if len(names) != len(want) {
    t.Errorf("without a question the names are %v", names)
  }
}

// TestKeysAgreeWithTheDisk verifies that two spellings of a file share a key
// exactly where the system opens the file under both.
//
//  1. Write a file and look it up under another letter case.
//  2. Compare the keys of the two spellings with the answer of that lookup, for
//     the file and for a file of a folder that does not exist.
//
// @evidence contracts/testing.md#behavioral-verification Key asks the running system about a real folder.
// @evidence contracts/testing.md#independent-expectations The lookup of the file under the other spelling decides, and no key takes part in it.
// @evidence contracts/testing.md#distinguishing-cases The same two names stand in an existing and below a missing folder, and a third name differs by a letter.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary folder. The kind of the folder is that of the running system.
func TestKeysAgreeWithTheDisk(t *testing.T) {
  folder := t.TempDir()
  file := filepath.Join(folder, "Rules.json")
  if err := os.WriteFile(file, nil, 0o600); err != nil {
    t.Fatal(err)
  }
  _, err := os.Stat(filepath.Join(folder, "rules.JSON"))
  for _, parent := range []string{folder, filepath.Join(folder, "missing")} {
    key := Key(filepath.Join(parent, "Rules.json"))
    if same := key == Key(filepath.Join(parent, "rules.JSON")); same != (err == nil) {
      t.Errorf("%s: one key %t, one file %t", parent, same, err == nil)
    }
    if key == Key(filepath.Join(parent, "Rule.json")) {
      t.Errorf("%s: two names share the key %s", parent, key)
    }
  }
}
