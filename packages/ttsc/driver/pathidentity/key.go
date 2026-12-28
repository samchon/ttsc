package pathidentity

import (
  "errors"
  "io/fs"
  "path/filepath"
  "slices"
  "strings"
  "syscall"
)

// LetterCase is what a file system says about two names in one folder that
// differ by letter case alone.
//
// @evidence contracts/common.md#principled-implementation A folder that is missing and a question that failed are answers of their own, because only the first one lets the parent decide.
// @evidence contracts/common.md#clear-and-simple-design One value replaces two flags whose fourth combination had no meaning.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The zero value is the unknown answer, which merges no names.
// @evidence contracts/common.md#meaningful-documentation Each value states what may be concluded from it.
// @evidence contracts/portability.md#os-neutral-implementation The answers cover a folder of Windows, a volume of a Mac and a system whose names always differ.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds an answer and computes nothing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type holds an answer and coordinates no question.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value holds no resource.
type LetterCase uint8

const (
  // CaseUnknown is a question that failed. No two names may be merged for it.
  CaseUnknown LetterCase = iota
  // CaseMissing is a folder that does not exist.
  CaseMissing
  // CaseIgnored makes two such names one.
  CaseIgnored
  // CaseTold makes two such names two.
  CaseTold
)

// Name is one name of a path, with the answer of the folder that holds it.
//
// @evidence contracts/common.md#principled-implementation The letter case belongs to the folder of each name, so one path can hold names of both kinds.
// @evidence contracts/common.md#clear-and-simple-design A name and its answer travel together instead of in two lists of one length.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Text keeps the spelling that was asked, and only a reader of Case may fold it.
// @evidence contracts/common.md#meaningful-documentation The sentence states whose answer Case is.
// @evidence contracts/portability.md#os-neutral-implementation Neither field depends on the system.
// @evidenceExclude contracts/performance.md#efficient-algorithms The type holds an answer and computes nothing.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work The type holds an answer and coordinates no question.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value holds no resource.
type Name struct {
  Text string
  Case LetterCase
}

// CaseIn asks how one folder treats the letter case of its names. It answers
// CaseMissing for a folder that does not exist, where Names asks the parent.
//
// @evidence contracts/common.md#principled-implementation The file system answers for this folder, and a system whose names always differ answers CaseTold without a question.
// @evidence contracts/common.md#clear-and-simple-design A caller that knows the folder needs no walk over the path above it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A missing folder and a failed question are returned as such and not replaced by a guess.
// @evidence contracts/common.md#meaningful-documentation The comment states in which answer it differs from Names.
// @evidence contracts/portability.md#os-neutral-implementation Each system has its own question under one answer.
// @evidence contracts/performance.md#efficient-algorithms One question for one folder.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A folder can change its treatment, so each call asks anew.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The question closes its handle, and nothing is retained.
func CaseIn(folder string) LetterCase {
  if folderCase == nil {
    return CaseTold
  }
  return folderCase(folder)
}

// namesNothing reports whether err says that no folder has the asked name. A
// file on the way is no folder either. Every other error, such as a refused
// permission, leaves the question open.
func namesNothing(err error) bool {
  return errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR)
}

// Names splits an absolute path below its volume and asks for each name how its
// folder treats the letter case.
//
// A missing folder would be made in its parent and take the parent's treatment,
// so the parent's answer holds for all names below it. Case is never CaseMissing.
//
// @evidence contracts/common.md#principled-implementation The file system answers for each folder of the path itself. Neither the system's name nor another folder of the volume stands in for it.
// @evidence contracts/common.md#clear-and-simple-design One walk serves a key, which merges only what is known to be one name, and a match, which must not lose a possible one.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A question that failed stays CaseUnknown and takes no answer from another folder.
// @evidence contracts/common.md#meaningful-documentation The comment states the answer below a missing folder and why.
// @evidence contracts/portability.md#os-neutral-implementation Each system has its own question, and one whose names always differ has none.
// @evidence contracts/performance.md#efficient-algorithms One question for each existing folder of the path, and none below a missing one or on a system without the question.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A folder can change its treatment, so each call asks anew. A caller with many paths keeps the answers for its own batch.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Each question closes its handle, and nothing is retained.
func Names(path string) (volume string, names []Name) {
  return namesOf(path, folderCase)
}

func namesOf(path string, ask func(folder string) LetterCase) (string, []Name) {
  cleaned := filepath.Clean(Plain(path))
  volume, text, _ := split(cleaned)
  if text == "" {
    return volume, nil
  }
  held, asking := CaseUnknown, ask != nil
  if !asking {
    held = CaseTold
  }
  parts := strings.Split(text, separator)
  names := make([]Name, len(parts))
  end := len(cleaned) - len(text)
  folder := cleaned[:end]
  for index, part := range parts {
    if asking {
      if answer := ask(folder); answer == CaseMissing {
        asking = false
      } else {
        held = answer
      }
    }
    names[index] = Name{Text: part, Case: held}
    end += len(part)
    folder = cleaned[:end]
    end += len(separator)
  }
  return volume, names
}

// Key returns the text that all spellings of an absolute path share which differ
// by letter case alone and name one place on the disk. It has slashes and
// resolves no link, so a caller that compares places takes the key of Real.
//
// @evidence contracts/common.md#principled-implementation Two names merge only where the folder that holds them says that it ignores the letter case, and by the letters that the compiler takes for one.
// @evidence contracts/common.md#clear-and-simple-design The key is the text of Names with the ignored letter case removed.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Folding every path of a system would merge two files of a folder that tells them apart. An unknown answer keeps the spelling.
// @evidence contracts/common.md#meaningful-documentation The comment states what shares a key and that links stay.
// @evidence contracts/portability.md#os-neutral-implementation A volume has no letter case on any system. The names follow the answers of their folders.
// @evidence contracts/performance.md#efficient-algorithms One question for each existing folder of the path. A system without the question copies no name.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A folder can change its treatment, so each call asks anew. A caller with many paths keeps the answers for its own batch.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Key(path string) string {
  return keyOf(path, folderCase)
}

func keyOf(path string, ask func(folder string) LetterCase) string {
  plain := filepath.Clean(Plain(path))
  if ask == nil || !filepath.IsAbs(plain) {
    return filepath.ToSlash(plain)
  }
  volume, names := namesOf(plain, ask)
  key := strings.Builder{}
  key.WriteString(strings.ToLower(filepath.ToSlash(volume)))
  if len(names) == 0 {
    key.WriteByte('/')
  }
  for _, name := range names {
    key.WriteByte('/')
    key.WriteString(fold(name.Text, name.Case != CaseIgnored))
  }
  return key.String()
}

// NearestExisting returns the physical path of the nearest folder on the way to
// path that the system can resolve, path itself first, and the names that path
// has below it. It reports false for a path without any.
//
// A name below can still exist: a folder without permission, a circle of links
// and a link without a target do not resolve either. Only an empty list of names
// proves that the whole path was followed.
//
// @evidence contracts/common.md#principled-implementation The system resolves the longest part of the path that it can, and the rest is returned as it was asked.
// @evidence contracts/common.md#clear-and-simple-design The resolved part and the rest stay apart, because only the first one has the spelling of the disk.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The rest is no proof of absence, and the comment names the states that look alike.
// @evidence contracts/common.md#meaningful-documentation The comment states what the names below may stand for and what an empty list proves.
// @evidence contracts/portability.md#os-neutral-implementation Physical resolves on each system, and the climb uses the path rules of that system.
// @evidence contracts/performance.md#efficient-algorithms An existing path costs one resolution. A missing one costs one more for each name below the nearest folder.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Links and folders change, so each call asks anew. A caller with many paths keeps the answers for its own batch.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func NearestExisting(path string) (physical string, below []string, found bool) {
  plain := Plain(path)
  absolute, err := filepath.Abs(plain)
  if err != nil {
    return filepath.Clean(plain), nil, false
  }
  for probe := absolute; ; {
    if resolved, err := Physical(probe); err == nil {
      slices.Reverse(below)
      return filepath.Clean(resolved), below, true
    }
    parent := filepath.Dir(probe)
    if parent == probe {
      return absolute, nil, false
    }
    below = append(below, filepath.Base(probe))
    probe = parent
  }
}

// Real returns the path of NearestExisting with the names below it, which is the
// physical path of an existing file and the place where a missing one would be.
//
// @evidence contracts/common.md#principled-implementation The physical part and the names below it make one path again.
// @evidence contracts/common.md#clear-and-simple-design Callers that compare places need the whole path and not its two parts.
// @evidence contracts/common.md#prohibited-implementation-shortcuts It decides nothing about existence. NearestExisting tells the parts apart.
// @evidence contracts/common.md#meaningful-documentation The sentence states the answer for an existing and for a missing file.
// @evidence contracts/portability.md#os-neutral-implementation The path rules are those of the running system.
// @evidence contracts/performance.md#efficient-algorithms The cost is that of NearestExisting and one join.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Links and folders change, so each call asks anew. A caller with many paths keeps the answers for its own batch.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
func Real(path string) string {
  physical, below, _ := NearestExisting(path)
  if len(below) == 0 {
    return physical
  }
  return filepath.Join(physical, filepath.Join(below...))
}
