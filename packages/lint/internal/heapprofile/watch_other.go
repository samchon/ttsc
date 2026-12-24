//go:build !linux

package heapprofile

import "os"

// snapshotRequest is nil: only the Linux CI experiment requests heap snapshots
// of a running session.
var snapshotRequest os.Signal
