package driver

import (
  "path/filepath"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// Membership reports whether the session can answer for the candidate
// paths and whether the loaded files still match the disk. A known change
// takes precedence over an unknown path, including an unchanged config.
//
// @evidence contracts/common.md#principled-implementation The disk supplies current content and the session owns the parsed text and unresolved lookups.
// @evidence contracts/common.md#clear-and-simple-design Check and build hosts share one decision for a question.
// @evidence contracts/common.md#prohibited-implementation-shortcuts An absent file or changed resolution invalidates equal metadata.
// @evidence contracts/common.md#meaningful-documentation The summary states what each answer means when evidence is mixed.
// @evidence contracts/portability.md#os-neutral-implementation Absolute names use the native path library and the Program's lookup policy.
// @evidence contracts/performance.md#efficient-algorithms The session compares indexed members and checks the recorded misses.
// @evidence contracts/performance.md#reuse-equivalent-work The Program remains available to answer later questions.
// @evidence contracts/performance.md#bound-retention-and-release-resources No answer or file text is retained beyond the question.
func (s *Session) Membership(paths []string) (known, same bool) {
  disk := compilerFS(s.overlay.disk())
  known = true
  for _, path := range paths {
    if !filepath.IsAbs(path) || !s.Contains(path) {
      known = false
      continue
    }
    text, ok := disk.ReadFile(shimtspath.RootedFilePathFromAbsolute(filepath.Clean(path)))
    if _, same := s.Holds(path, text); !ok || !same {
      return true, false
    }
    if !s.Accepts(path) {
      known = false
    }
  }
  return known, known
}
