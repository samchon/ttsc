//go:build !windows

package lspserver

import (
  "strings"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

func newProjectInputGlobSubject(location string) projectInputGlobSubject {
  return projectInputGlobSubject{
    found:    true,
    segments: strings.Split(pathidentity.Key(pathidentity.Real(location)), "/"),
  }
}
