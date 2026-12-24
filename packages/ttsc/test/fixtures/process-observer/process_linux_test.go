package main

import (
	"testing"

	"golang.org/x/sys/unix"
)

// TestLinuxPidfdFlagsReadTheExit Verifies the reading of a polled pidfd.
//
// 1. Read an exit, a reaped exit and a live process.
// 2. Refuse an error and an invalid descriptor, even beside an exit.
//
// @evidence contracts/testing.md#behavioral-verification Calls the function that poll reads its native answer with.
// @evidence contracts/testing.md#independent-expectations The values are the constants of the system's own interface.
// @evidence contracts/testing.md#distinguishing-cases An exit, a live process and an unexpected answer are three outcomes.
// @evidence contracts/testing.md#execution-ownership One native Go test in one process; it starts no other.
func TestLinuxPidfdFlagsReadTheExit(t *testing.T) {
	for _, row := range []struct {
		flags          int16
		retired, fails bool
	}{
		{0, false, false},
		{unix.POLLIN, true, false},
		{unix.POLLHUP, true, false},
		{unix.POLLERR, false, true},
		{unix.POLLIN | unix.POLLNVAL, false, true},
	} {
		if retired, err := exitedFlags(row.flags); retired != row.retired || (err != nil) != row.fails {
			t.Errorf("flags %#x read as retired=%v, %v", row.flags, retired, err)
		}
	}
}
