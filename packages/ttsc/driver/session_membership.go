package driver

import (
  "path/filepath"

  "github.com/microsoft/typescript-go/shim/ast"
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
// @evidence contracts/performance.md#reuse-equivalent-work Each distinct spelling is indexed and read at most once. All members share the package probes and the folder listings.
// @evidence contracts/performance.md#bound-retention-and-release-resources No answer or file text is retained beyond the question.
func (s *Session) Membership(paths []string) (known, same bool) {
  if s.prog == nil || s.prog.TSProgram == nil || len(paths) == 0 {
    return false, false
  }
  current := s.overlay.disk()
  disk := compilerFS(current)
  var single [1]shimtspath.PathKey
  members := single[:0]
  var seen map[string]struct{}
  if len(paths) > 1 {
    members = make([]shimtspath.PathKey, 0, len(paths))
    seen = make(map[string]struct{}, len(paths))
  }
  known = true
  respelled := s.respelledSources()
  for _, path := range paths {
    if !filepath.IsAbs(path) {
      known = false
      continue
    }
    if seen != nil {
      if _, duplicate := seen[path]; duplicate {
        continue
      }
      seen[path] = struct{}{}
    }
    file, redirected := s.indexedSource(path, respelled)
    if file == nil {
      known = false
      continue
    }
    if redirected {
      return true, false
    }
    text, ok := disk.ReadFile(shimtspath.RootedFilePathFromAbsolute(filepath.Clean(path)))
    if !ok || !s.matchesContent(file, text) {
      return true, false
    }
    members = append(members, file.PathKey())
    if s.configures(file) {
      known = false
    }
  }
  if s.missed.Has(current, members...) {
    return true, false
  }
  return known, known
}

func (s *Session) matchesContent(file *ast.SourceFile, content string) bool {
  if preamble := s.prog.SourcePreamble; preamble != "" {
    content = ApplySourcePreambleToFile(string(file.FileName()), content, preamble)
  }
  return parsedFrom(file, content)
}
