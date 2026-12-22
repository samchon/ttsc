//go:build !windows

package lspserver

import "strings"

func newProjectInputGlobSubject(location string) projectInputGlobSubject {
  return projectInputGlobSubject{
    found:    true,
    segments: strings.Split(projectInputPathKey(realProjectInputPath(location)), "/"),
  }
}
