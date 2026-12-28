package pathidentity

import "syscall"

// folderCase asks the volume of folder. A Mac can hold volumes of both kinds, so
// the system alone does not decide.
var folderCase = func(folder string) LetterCase {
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
