package main

import (
	"testing"

	"golang.org/x/sys/windows"
)

// TestWindowsWaitStateReadsTheExit Verifies the reading of a wait for the
// process object.
//
// 1. Read an ended and a pending wait.
// 2. Refuse an abandoned and an unknown state.
//
// @evidence contracts/testing.md#behavioral-verification Calls the function that poll reads its native answer with.
// @evidence contracts/testing.md#independent-expectations The values are the constants of the system's own interface.
// @evidence contracts/testing.md#distinguishing-cases An exit, a live process and an unexpected answer are three outcomes.
// @evidence contracts/testing.md#execution-ownership One native Go test in one process; it starts no other.
func TestWindowsWaitStateReadsTheExit(t *testing.T) {
	for _, row := range []struct {
		state          uint32
		retired, fails bool
	}{
		{windows.WAIT_OBJECT_0, true, false},
		{uint32(windows.WAIT_TIMEOUT), false, false},
		{windows.WAIT_ABANDONED, false, true},
		{7, false, true},
	} {
		if retired, err := exitedState(row.state); retired != row.retired || (err != nil) != row.fails {
			t.Errorf("state %#x reads as retired=%v, %v", row.state, retired, err)
		}
	}
}
