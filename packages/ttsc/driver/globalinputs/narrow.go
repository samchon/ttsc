package globalinputs

import (
  "slices"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/checker"
)

// Narrow returns the unique provider keys with the files their program-wide
// declarations depend on, sorted. It reuses the caller's slice.
//
// files maps every key of edges to its bound source file and check belongs to
// their Program. A provider counts with its whole import closure instead when
// check is nil, and when that closure holds declaration files alone: those are
// rarely edited, so following every name of a type package would cost more
// than the narrower list saves.
//
// @evidence contracts/common.md#principled-implementation Every file a declaration's type passes through is listed, and an inferred or unresolved type lists the closure of its own file.
// @evidence contracts/common.md#clear-and-simple-design Dependencies decides what a declaration reads; this function turns the answers into keys.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No provider is narrowed without a checker, and a file outside the graph brings in the provider's closure.
// @evidence contracts/common.md#meaningful-documentation Native prose defines the inputs and both cases that keep the closure.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Keys are supplied by the caller and compared exactly.
// @evidence contracts/performance.md#efficient-algorithms One traversal of the edges finds the providers worth a walk, and all walks share one visited set.
// @evidence contracts/performance.md#reuse-equivalent-work A declaration several providers name is followed once.
// @evidence contracts/performance.md#bound-retention-and-release-resources The sets grow with the keys reached and only the returned slice leaves the call.
func Narrow(providers []string, edges map[string][]string, files map[string]*ast.SourceFile, check *checker.Checker) []string {
  included := make(map[string]bool, len(providers))
  add := func(key string) {
    if !included[key] {
      included[key] = true
      providers = append(providers, key)
    }
  }
  owned := len(providers)
  for _, provider := range providers {
    included[provider] = true
  }
  closed := map[string]bool{}
  closure := func(key string) {
    if closed[key] {
      return
    }
    for _, reached := range Closure([]string{key}, edges) {
      add(reached)
      closed[reached] = true
    }
  }
  var keys map[*ast.SourceFile]string
  walk := Dependencies{Checker: check}
  for _, provider := range providers[:owned] {
    if check == nil || files[provider] == nil || !reachesSource(provider, edges, files) {
      closure(provider)
      continue
    }
    if keys == nil {
      keys = make(map[*ast.SourceFile]string, len(files))
      for key, file := range files {
        keys[file] = key
      }
    }
    // A name can reach a file the graph leaves out, as a redirected package.
    // Nothing describes that file, so its provider keeps the closure.
    report := func(include func(string)) func(*ast.SourceFile) bool {
      return func(file *ast.SourceFile) bool {
        if key, known := keys[file]; known {
          include(key)
        } else if file == nil || !isBundled(file) {
          closure(provider)
        }
        return false
      }
    }
    walk.Names, walk.Closure, walk.Unknown = report(add), report(closure), report(closure)
    walk.Of(files[provider])
  }
  slices.Sort(providers)
  return providers
}

// reachesSource reports whether provider references a file that is not a
// declaration file, directly or transitively.
func reachesSource(provider string, edges map[string][]string, files map[string]*ast.SourceFile) bool {
  seen := map[string]bool{provider: true}
  for queue := []string{provider}; len(queue) != 0; {
    key := queue[len(queue)-1]
    queue = queue[:len(queue)-1]
    for _, target := range edges[key] {
      if seen[target] {
        continue
      }
      if file := files[target]; file == nil || !file.IsDeclarationFile {
        return true
      }
      seen[target] = true
      queue = append(queue, target)
    }
  }
  return false
}
