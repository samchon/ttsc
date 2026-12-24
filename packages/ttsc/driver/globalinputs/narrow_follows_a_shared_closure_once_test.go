package globalinputs

import (
  "fmt"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/checker"
  "github.com/microsoft/typescript-go/shim/core"
  "github.com/microsoft/typescript-go/shim/parser"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestNarrowFollowsASharedClosureOnce verifies the references of a file are
// asked for a fixed number of times, however many providers lead to it.
//
// The scripts of a type package reference each other. One traversal per
// provider made each edit of a resident host cost their number squared.
//
//  1. Chain forty provider declaration files into a cycle that ends in a leaf.
//  2. Narrow with a declaration leaf, a source leaf, and no checker.
//  3. Require the exact list and at most two questions per file.
//
// @evidence contracts/testing.md#behavioral-verification The production traversal answers over real parsed files.
// @evidence contracts/testing.md#independent-expectations The chain's own shape states which files are reached; a leaf that is a source file belongs to no provider whose declarations name nothing.
// @evidence contracts/testing.md#distinguishing-cases A source leaf at the end of the chain must reach its first provider, and a cycle must not repeat.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that counts calls; it opens no file and starts no process.
func TestNarrowFollowsASharedClosureOnce(t *testing.T) {
  t.Parallel()
  const length = 40
  for _, row := range []struct {
    name, leaf string
    check      *checker.Checker
    listed     bool
  }{
    {"declaration files alone", "leaf.d.ts", &checker.Checker{}, true},
    {"a source file at the end", "leaf.ts", &checker.Checker{}, false},
    {"no checker", "leaf.ts", nil, true},
  } {
    files := map[string]*ast.SourceFile{}
    edges := map[string][]string{}
    parse := func(name string) {
      files[name] = parser.ParseSourceFile(
        ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute("/project/" + name)}, "export {};\n", core.ScriptKindTS,
      )
    }
    var providers []string
    for index := range length {
      name := fmt.Sprintf("p%02d.d.ts", index)
      parse(name)
      providers = append(providers, name)
      if index != 0 {
        edges[providers[index-1]] = []string{name}
      }
    }
    parse(row.leaf)
    edges[providers[length-1]] = []string{providers[length/2], row.leaf}
    want := slices.Clone(providers)
    if row.listed {
      want = append(want, row.leaf)
      slices.Sort(want)
    }

    asked := map[string]int{}
    got := narrow(slices.Clone(providers), func(key string) []string {
      asked[key]++
      return edges[key]
    }, files, row.check)
    if !slices.Equal(got, want) {
      t.Errorf("%s: %v, want %v", row.name, got, want)
    }
    for key, count := range asked {
      if count > 2 {
        t.Errorf("%s: the references of %s were asked for %d times", row.name, key, count)
      }
    }
  }
}
