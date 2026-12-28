package lspserver

import "syscall"

// projectInputDirectoryIgnoresCase asks the volume of directory. A Mac can hold
// volumes of both kinds, so the system alone does not decide.
func projectInputDirectoryIgnoresCase(directory string) (ignored, known bool) {
  const caseSensitive = 11 // _PC_CASE_SENSITIVE of unistd.h
  answer, err := syscall.Pathconf(directory, caseSensitive)
  return answer == 0, err == nil && answer >= 0
}
