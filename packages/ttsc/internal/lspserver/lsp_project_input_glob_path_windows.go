//go:build windows

package lspserver

import (
  "path/filepath"
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// newProjectInputGlobSubject takes the letter case of each name from its folder.
// A folder that gives no answer admits both spellings, because a lost change is
// worse than one that is checked in vain.
func newProjectInputGlobSubject(location string) projectInputGlobSubject {
  physical, below, found := pathidentity.NearestExisting(location)
  if !found {
    return projectInputGlobSubject{}
  }
  volume, names := pathidentity.Names(physical)
  subject := projectInputGlobSubject{found: true, volume: strings.ToLower(filepath.ToSlash(volume))}
  add := func(name string, answer pathidentity.LetterCase) {
    subject.segments = append(subject.segments, name)
    subject.caseSensitive = append(subject.caseSensitive, answer == pathidentity.CaseTold)
  }
  for _, name := range names {
    add(name.Text, name.Case)
  }
  if len(below) != 0 {
    answer := pathidentity.CaseIn(physical)
    for _, name := range below {
      add(name, answer)
    }
  }
  return subject
}
