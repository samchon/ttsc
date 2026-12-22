package heapprofile

import (
  "os"
  "syscall"
)

// snapshotRequest is the signal that asks a watched session for a snapshot.
var snapshotRequest os.Signal = syscall.SIGUSR1
