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
// @evidence contracts/performance.md#efficient-algorithms One traversal of the edges finds the providers worth a walk, all closures share a second one, and all walks share one visited set.
// @evidence contracts/performance.md#reuse-equivalent-work A declaration or closure several providers lead to is followed once.
// @evidence contracts/performance.md#bound-retention-and-release-resources The sets grow with the keys reached and only the returned slice leaves the call.
func Narrow(providers []string, edges map[string][]string, files map[string]*ast.SourceFile, check *checker.Checker) []string {
  return narrow(providers, func(key string) []string { return edges[key] }, files, check)
}

func narrow(providers []string, targets func(string) []string, files map[string]*ast.SourceFile, check *checker.Checker) []string {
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
  // The providers of a type package share most of their closures, so a key an
  // earlier closure passed is not followed again (samchon/ttsc#2798).
  closed := map[string]bool{}
  closure := func(key string) {
    for queue := []string{key}; len(queue) != 0; {
      reached := queue[len(queue)-1]
      queue = queue[:len(queue)-1]
      if closed[reached] {
        continue
      }
      closed[reached] = true
      add(reached)
      queue = append(queue, targets(reached)...)
    }
  }
  var reaching map[string]bool
  if check != nil {
    reaching = reachingSource(providers, targets, files)
  }
  var keys map[*ast.SourceFile]string
  walk := Dependencies{Checker: check}
  for _, provider := range providers[:owned] {
    if files[provider] == nil || !reaching[provider] {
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

// reachingSource returns the keys, among providers and the declaration files
// they reference, that lead to a file that is not a declaration file. It
// follows each reference once forward and once back.
func reachingSource(providers []string, targets func(string) []string, files map[string]*ast.SourceFile) map[string]bool {
  reaching := map[string]bool{}
  importers := map[string][]string{}
  seen := make(map[string]bool, len(providers))
  for _, provider := range providers {
    seen[provider] = true
  }
  var sources []string
  for queue := slices.Clone(providers); len(queue) != 0; {
    key := queue[len(queue)-1]
    queue = queue[:len(queue)-1]
    for _, target := range targets(key) {
      if file := files[target]; file == nil || !file.IsDeclarationFile {
        if !reaching[key] {
          reaching[key] = true
          sources = append(sources, key)
        }
        continue
      }
      importers[target] = append(importers[target], key)
      if !seen[target] {
        seen[target] = true
        queue = append(queue, target)
      }
    }
  }
  for len(sources) != 0 {
    key := sources[len(sources)-1]
    sources = sources[:len(sources)-1]
    for _, importer := range importers[key] {
      if !reaching[importer] {
        reaching[importer] = true
        sources = append(sources, importer)
      }
    }
  }
  return reaching
}
