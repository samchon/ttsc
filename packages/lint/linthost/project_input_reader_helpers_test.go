package linthost

import (
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// newDiskInputReader returns a reader with an empty ledger over the disk.
func newDiskInputReader() *projectInputReader {
  return newProjectInputReader(inputledger.New(osvfs.FS()))
}
