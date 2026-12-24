package main

import (
	"os"
	"runtime"
	"testing"
)

// TestOriginalReferenceTracksEnrolledLifetime Verifies the kernel reference of a
// live process, taken from this process itself.
//
// 1. Enroll this process and observe twice that it lives.
// 2. Release the reference and require every later use to be refused.
// 3. Refuse to enroll a PID that no process has.
//
// How each platform reports an exit is read in process_<platform>_test.go, and
// what the session makes of it in the protocol case.
//
// @evidence contracts/testing.md#behavioral-verification Calls the actual platform acquire, poll and close primitives.
// @evidence contracts/testing.md#independent-expectations A running test process is alive by definition.
// @evidence contracts/testing.md#distinguishing-cases A live process, a released reference and an absent process have different outcomes.
// @evidence contracts/testing.md#execution-ownership One native Go test in one process; it starts no other.
func TestOriginalReferenceTracksEnrolledLifetime(t *testing.T) {
	self, err := acquireReference(os.Getpid())
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if retired, err := self.poll(0); err != nil || retired {
			t.Fatalf("this process is observed as retired=%v, %v", retired, err)
		}
	}
	if value := self.identity(); value.Kernel == "" || (runtime.GOOS == "windows") != (value.Creation != "") {
		t.Fatalf("missing original identity: %+v", value)
	}
	if err := self.close(); err != nil {
		t.Fatal(err)
	}
	if _, err := self.poll(0); err == nil {
		t.Fatal("released original reference was accepted")
	}
	if err := self.close(); err == nil {
		t.Fatal("original reference was released twice")
	}
	if absent, err := acquireReference(1<<30 + 1); err == nil {
		_ = absent.close()
		t.Fatal("an absent process was enrolled")
	}
}
