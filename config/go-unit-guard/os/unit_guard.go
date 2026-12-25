package os

import (
  "runtime"
  "sync/atomic"
  "syscall"
  "unsafe"
)

// The files of this folder join package os in the Go unit tests alone. They find
// what a unit test may not do: wait for real time, reach another machine, start a
// program or write outside of its temporary folder. config/go-unit-guard.mjs lets
// the functions of the standard library that do these things ask them.
//
// The rest of the build knows package os without these files, and refers to its
// functions, variables and types by number. go:linkname takes a function or a
// variable out of that numbering, so each one here has it, and no type has a
// name of its own. An import that package os does not have would show as well.

// unitDeed is one thing a unit test may not do, with the code that asked for it.
// The end of a timer is one, so ends holds the moment until it has come.
type unitDeed = struct {
  next    unsafe.Pointer
  what    string
  ends    int64
  count   int
  callers [64]uintptr
}

// unitDeeds points to the latest deed.
//
//go:linkname unitDeeds
var unitDeeds unsafe.Pointer

// unitHeld counts the timers that were held.
//
//go:linkname unitHeld
var unitHeld int64

// unitRecord tells a deed that happens now.
//
//go:linkname unitRecord
func unitRecord(what string) {
  unitKeep(what, 0)
}

// unitKeep keeps a deed until the tests have run. It takes no lock, because a
// deed can happen on any goroutine and under any lock.
//
//go:linkname unitKeep
func unitKeep(what string, ends int64) {
  latest := &unitDeed{what: what, ends: ends}
  latest.count = runtime.Callers(2, latest.callers[:])
  for {
    latest.next = atomic.LoadPointer(&unitDeeds)
    if atomic.CompareAndSwapPointer(&unitDeeds, latest.next, unsafe.Pointer(latest)) {
      return
    }
  }
}

// unitHold takes the moment at which a timer outside of a bubble ends and
// returns the one at which it ends instead.
//
// Up to a millisecond is a turn: it lets other goroutines run, and no result can
// depend on its length. A longer timer lasts at least half a minute, far longer
// than a unit test. So a deadline that only ends a hung test changes nothing,
// whatever the speed of the machine, and a test that needs time to pass gets no
// further. Only the end of such a timer is a deed, because nothing waited for
// one that was stopped. The connection of a test and the random numbers of
// package crypto start such timers as well.
//
// The runtime knows a timer by a type that importers know too, so nothing can be
// added to it. The moment identifies the timer: the clock of Windows stands still
// for a while, so each gets a nanosecond of its own.
//
//go:linkname unitHold
func unitHold(now, when int64) int64 {
  rest := when - now
  // A timer without an end has the last moment there is.
  if rest <= 1_000_000 || rest > 1<<62 {
    return when
  }
  when = now + max(rest, 30_000_000_000) + atomic.AddInt64(&unitHeld, 1)
  unitKeep("waits for real time", when)
  return when
}

// unitEnds tells that the timer of this moment ends.
//
//go:linkname unitEnds
func unitEnds(when int64) {
  for latest := (*unitDeed)(atomic.LoadPointer(&unitDeeds)); latest != nil; latest = (*unitDeed)(latest.next) {
    if atomic.LoadInt64(&latest.ends) == when {
      atomic.StoreInt64(&latest.ends, 0)
      return
    }
  }
}

// unitJudge names the code of every deed once and returns the exit code of the
// test binary, which fails for any of them.
//
//go:linkname unitJudge
func unitJudge(code int) int {
  counts := map[string]int{}
  var order []string
  for latest := (*unitDeed)(atomic.SwapPointer(&unitDeeds, nil)); latest != nil; latest = (*unitDeed)(latest.next) {
    if atomic.LoadInt64(&latest.ends) != 0 {
      continue
    }
    report := unitDescribe(latest)
    if report == "" {
      continue
    }
    if counts[report] == 0 {
      order = append(order, report)
    }
    counts[report]++
  }
  for index := len(order) - 1; index >= 0; index-- {
    code = 1
    unitPrint("A unit test " + order[index] + "    (" + unitDecimal(counts[order[index]]) + " times)\n")
  }
  return code
}

// unitDescribe writes a deed with the calls that led to it. It returns nothing
// for a timer that package testing starts for itself, which are the limit of the
// run and the pause before it removes a busy folder again.
//
//go:linkname unitDescribe
func unitDescribe(latest *unitDeed) string {
  report := latest.what + "\n"
  frames := runtime.CallersFrames(latest.callers[:latest.count])
  for timer := true; ; {
    frame, more := frames.Next()
    if timer && !unitBegins(frame.Function, "os.unit") &&
      !unitBegins(frame.Function, "runtime.") && !unitBegins(frame.Function, "time.") {
      if unitBegins(frame.Function, "testing.") {
        return ""
      }
      timer = false
    }
    if !timer && frame.Function != "" && frame.Function != "runtime.goexit" {
      report += "    " + frame.Function + " " + frame.File + ":" + unitDecimal(frame.Line) + "\n"
    }
    if !more {
      return report
    }
  }
}

//go:linkname unitBegins
func unitBegins(text, start string) bool {
  return len(text) >= len(start) && text[:len(start)] == start
}

//go:linkname unitDecimal
func unitDecimal(value int) string {
  if value < 10 {
    return string(rune('0' + value))
  }
  return unitDecimal(value/10) + string(rune('0'+value%10))
}

//go:linkname unitPrint
func unitPrint(text string) {
  for output := []byte(text); len(output) != 0; {
    written, err := syscall.Write(syscall.Stdout, output)
    if err != nil || written <= 0 {
      return
    }
    output = output[written:]
  }
}
