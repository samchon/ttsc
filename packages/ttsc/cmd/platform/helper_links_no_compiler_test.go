package main

import (
  "go/parser"
  "go/token"
  "os"
  "path/filepath"
  "strconv"
  "strings"
  "testing"
)

// TestHelperLinksNoCompiler verifies the platform helper does not import TypeScript-Go.
//
// Its processes rest beside every watch and every plugin build. One import of
// the compiler makes each of them initialize the compiler's packages and hold
// about three times the memory at rest (samchon/ttsc#2902).
//
//  1. Follow the imports of this command through ttsc's own packages, in the
//     files of every operating system.
//  2. Require both resting commands to be reached and no TypeScript-Go package.
//  3. Follow those of the compile host the same way: the compiler is found.
//
// @evidence contracts/testing.md#behavioral-verification The import declarations of the production sources are read, which decide what the linker takes into the program.
// @evidence contracts/testing.md#independent-expectations Upstream's module path prefix is written out. No memory figure is asserted, since it depends on the machine.
// @evidence contracts/testing.md#distinguishing-cases The compile host is followed by the same function and does reach the compiler, so a walk that finds nothing cannot pass.
// @evidence contracts/testing.md#execution-ownership One in-process unit reads source files of its own module; it starts no build and no process.
func TestHelperLinksNoCompiler(t *testing.T) {
  helper := followImports(t, "cmd/platform")
  for _, reached := range []string{"internal/watchhelper", "internal/sourceprocess"} {
    if _, ok := helper.importers[reached]; !ok {
      t.Errorf("%s was not reached", reached)
    }
  }
  if helper.compiler != "" {
    t.Errorf("the platform helper links the compiler: %s", helper.compiler)
  }
  if host := followImports(t, "cmd/ttsc-compile"); host.compiler == "" {
    t.Errorf("no compiler was found among %v", host.importers)
  }
}

// reachedImports is what one command reaches through the packages of ttsc.
type reachedImports struct {
  // importers names each reached package by its folder, with the package that
  // imports it.
  importers map[string]string
  // compiler is the chain to the first TypeScript-Go package, or empty.
  compiler string
}

// followImports reads the imports of the package in folder and of every ttsc
// package they reach. Test files are left out, build constraints are not asked.
//
// Common: Principled implementation: Import declarations are parsed by Go's own parser, not matched as text.
// Common: Clear and simple design: One queue visits each package once and keeps who imported it.
// Common: Prohibited implementation shortcuts: An unreadable folder or file fails the test, so no package is left out in silence.
// Common: Meaningful documentation: Native prose states which files are read.
func followImports(t *testing.T, folder string) reachedImports {
  t.Helper()
  const own, upstream = "github.com/samchon/ttsc/packages/ttsc/", "github.com/microsoft/"
  found := reachedImports{importers: map[string]string{folder: ""}}
  for queue := []string{folder}; len(queue) != 0; queue = queue[1:] {
    current := queue[0]
    directory := filepath.Join("..", "..", filepath.FromSlash(current))
    entries, err := os.ReadDir(directory)
    if err != nil {
      t.Fatal(err)
    }
    for _, entry := range entries {
      name := entry.Name()
      if !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
        continue
      }
      file, err := parser.ParseFile(token.NewFileSet(), filepath.Join(directory, name), nil, parser.ImportsOnly)
      if err != nil {
        t.Fatal(err)
      }
      for _, declared := range file.Imports {
        target, err := strconv.Unquote(declared.Path.Value)
        if err != nil {
          t.Fatal(err)
        }
        if strings.HasPrefix(target, upstream) {
          if found.compiler == "" {
            found.compiler = target
            for from := current; from != ""; from = found.importers[from] {
              found.compiler = from + " > " + found.compiler
            }
          }
          continue
        }
        next, ok := strings.CutPrefix(target, own)
        if _, known := found.importers[next]; !ok || known {
          continue
        }
        found.importers[next] = current
        queue = append(queue, next)
      }
    }
  }
  return found
}
