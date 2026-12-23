package driver_test

import (
  "go/parser"
  "go/token"
  "os"
  "path/filepath"
  "slices"
  "strconv"
  "strings"
  "testing"
)

// TestPluginBuildsCompileNoNeedlessPackage verifies which packages of a plugin
// build wait for the whole compiler.
//
// The first build of a plugin compiles everything the driver reaches. A package
// that stands on the compiler starts after it, reads its types and holds up the
// packages above, so even a few lines cost every such build. Two of them came
// in unnoticed: a seam of the module's tests, and the command functions that
// only the prebuilt helper runs.
//
//  1. Follow the imports of the driver and of the utility command through this
//     module, its facades and its bridges.
//  2. Require exactly the named packages to reach the compiler package.
//
// @evidence contracts/testing.md#behavioral-verification The imports of the shipped sources are what the Go build follows, and the case counts the packages they put behind the compiler.
// @evidence contracts/testing.md#independent-expectations The list is authored: the two entries, the one driver package that asks a Program, and the bridge with its facade over upstream's compiler and incremental state.
// @evidence contracts/testing.md#distinguishing-cases A package that only a test needs and a package that only the helper needs each add a name, while a package that names no Program adds none.
// @evidence contracts/testing.md#execution-ownership An in-process Go test that reads import clauses of this module and starts no process.
func TestPluginBuildsCompileNoNeedlessPackage(t *testing.T) {
  root := filepath.Join("..", "..")
  directories := map[string]string{
    "github.com/samchon/ttsc/packages/ttsc/":    root,
    "github.com/microsoft/typescript-go/shim/":  filepath.Join(root, "shim"),
    "github.com/microsoft/TypeScript/tsc/shim/": filepath.Join(root, "bridge"),
  }
  const upstream = "github.com/microsoft/TypeScript/tsc/internal/"
  imports := func(directory string) []string {
    entries, err := os.ReadDir(directory)
    if err != nil {
      t.Fatal(err)
    }
    var found []string
    for _, entry := range entries {
      if name := entry.Name(); entry.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
        continue
      }
      file, err := parser.ParseFile(token.NewFileSet(), filepath.Join(directory, entry.Name()), nil, parser.ImportsOnly)
      if err != nil {
        t.Fatal(err)
      }
      for _, clause := range file.Imports {
        path, err := strconv.Unquote(clause.Path.Value)
        if err != nil {
          t.Fatal(err)
        }
        found = append(found, path)
      }
    }
    return found
  }

  waits := map[string]bool{}
  var visit func(path string) bool
  visit = func(path string) bool {
    if known, seen := waits[path]; seen {
      return known
    }
    // Upstream's own packages are not followed. Those of its command all stand
    // on the compiler package.
    if inner, internal := strings.CutPrefix(path, upstream); internal {
      waits[path] = inner == "compiler" || strings.HasPrefix(inner, "execute/")
      return waits[path]
    }
    waits[path] = false
    for prefix, directory := range directories {
      if inner, owned := strings.CutPrefix(path, prefix); owned {
        for _, next := range imports(filepath.Join(directory, filepath.FromSlash(inner))) {
          if visit(next) {
            waits[path] = true
          }
        }
      }
    }
    return waits[path]
  }
  visit("github.com/samchon/ttsc/packages/ttsc/driver")
  visit("github.com/samchon/ttsc/packages/ttsc/utility")

  var waiting []string
  for path, waited := range waits {
    if waited {
      waiting = append(waiting, path)
    }
  }
  slices.Sort(waiting)
  want := []string{
    "github.com/microsoft/TypeScript/tsc/internal/compiler",
    "github.com/microsoft/TypeScript/tsc/internal/execute/incremental",
    "github.com/microsoft/TypeScript/tsc/shim/compiler",
    "github.com/microsoft/typescript-go/shim/compiler",
    "github.com/samchon/ttsc/packages/ttsc/driver",
    "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs",
    "github.com/samchon/ttsc/packages/ttsc/utility",
  }
  if !slices.Equal(waiting, want) {
    t.Errorf("packages behind the compiler:\n%s\nwant:\n%s", strings.Join(waiting, "\n"), strings.Join(want, "\n"))
  }
}
