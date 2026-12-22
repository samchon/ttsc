package main

import (
	"testing"

	"golang.org/x/sys/unix"
)

// TestDarwinExitEventNamesItsProcess Verifies that only the exit of the enrolled
// process retires it, and that the retirement stays after its event is consumed.
//
// 1. Accept the exit event of the registered PID.
// 2. Refuse a failed event and one of another process, filter or kind.
// 3. Poll a reference whose event was already consumed.
//
// @evidence contracts/testing.md#behavioral-verification Calls the function that poll reads its native answer with.
// @evidence contracts/testing.md#independent-expectations The values are the constants of the system's own interface.
// @evidence contracts/testing.md#distinguishing-cases An exit, a live process and an unexpected answer are three outcomes.
// @evidence contracts/testing.md#execution-ownership One native Go test in one process; it starts no other.
func TestDarwinExitEventNamesItsProcess(t *testing.T) {
	exit := unix.Kevent_t{Ident: 9, Filter: unix.EVFILT_PROC, Fflags: unix.NOTE_EXIT}
	if err := requireExit(exit, 9); err != nil {
		t.Fatal(err)
	}
	failed, filter, kind := exit, exit, exit
	failed.Flags = unix.EV_ERROR
	filter.Filter = unix.EVFILT_READ
	kind.Fflags = unix.NOTE_FORK
	for _, event := range []unix.Kevent_t{failed, filter, kind} {
		if requireExit(event, 9) == nil {
			t.Errorf("%+v retired the process", event)
		}
	}
	if requireExit(exit, 8) == nil {
		t.Error("the exit of another process retired this one")
	}
	if retired, err := (&darwinReference{retired: true}).poll(0); err != nil || !retired {
		t.Errorf("a consumed exit is observed as retired=%v, %v", retired, err)
	}
}
