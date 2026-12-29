package finalpath

import "testing"

// TestComponentsBelowRejectsShorterPhysicalPath verifies that componentsBelow
// returns false when the candidate folder has more path components than the
// resolved physical share path, and that keepDrive continues walking instead
// of slicing out of bounds.
//
//  1. Call componentsBelow with a deeper folder path than the physical path and
//     assert it reports (nil, false).
//  2. Call keepDrive where the drive root maps to a deeper network share path
//     than the resolved physical path and verify keepDrive preserves the target.
//
// @evidence contracts/testing.md#behavioral-verification Calls componentsBelow and keepDrive directly with pure in-memory paths and a stub resolver.
// @evidence contracts/testing.md#independent-expectations A deeper ancestor cannot be a prefix of a shorter physical share path, and keepDrive must fall back to the resolved drive-relative path when the root share does not enclose physical.
// @evidence contracts/testing.md#distinguishing-cases Exercises the len(above) > len(all) rejection boundary both directly and through keepDrive's ancestor walk.
// @evidence contracts/testing.md#execution-ownership Pure in-memory Go unit test owned by package finalpath with no OS or filesystem dependencies.
func TestComponentsBelowRejectsShorterPhysicalPath(t *testing.T) {
  rest, ok := componentsBelow(`\\server\share\deep\folder`, `\\server\share\deep`)
  if ok || rest != nil {
    t.Fatalf("componentsBelow(deeper, shorter) = (%v, %v), want (nil, false)", rest, ok)
  }

  got := keepDrive(`Z:\sub\file.ts`, `\\server\share\file.ts`, func(path string) (string, error) {
    if path == `Z:\` {
      return `\\server\share\deeper\mount`, nil
    }
    return `\\server\share`, nil
  })
  if got != `Z:\sub\file.ts` {
    t.Fatalf("keepDrive = %q, want %q", got, `Z:\sub\file.ts`)
  }
}
