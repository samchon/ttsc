package pathidentity

import (
  "os"
  "syscall"
)

// folderCase asks the volume of folder. A Mac can hold volumes of both kinds, so
// the system alone does not decide. A regular file is no folder either.
var folderCase = func(folder string) LetterCase {
  info, err := os.Stat(folder)
  if err != nil {
    if namesNothing(err) {
      return CaseMissing
    }
    return CaseUnknown
  }
  if !info.IsDir() {
    return CaseMissing
  }
  const caseSensitive = 11 // _PC_CASE_SENSITIVE of unistd.h
  answer, err := syscall.Pathconf(folder, caseSensitive)
  switch {
  case namesNothing(err):
    return CaseMissing
  case err != nil || answer < 0:
    return CaseUnknown
  case answer == 0:
    return CaseIgnored
  default:
    return CaseTold
  }
}
