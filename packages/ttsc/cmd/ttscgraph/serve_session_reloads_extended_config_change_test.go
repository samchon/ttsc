package main

import (
  "os"
  "path/filepath"
  "testing"

  shimcore "github.com/microsoft/typescript-go/shim/core"
)

// TestServeSessionReloadsExtendedConfigChange verifies the session follows
// every config its tsconfig extends, and the way each one was found.
//
// Watching only the requested tsconfig misses options inherited from a base
// file. Watching the found files alone misses a config extended through a
// package: a nearer installation or another manifest entry selects a different
// file while the old one stays unchanged on the disk.
//
//  1. Extend a local config and one from a package above the project.
//  2. Change one input, and require a reload that applies the new options.
//  3. Require the next answer to be unchanged.
//
// @evidence contracts/testing.md#behavioral-verification Every row reads the compiler options of the session after its answer, so a reload that keeps the older config fails as well as an unchanged answer.
// @evidence contracts/testing.md#independent-expectations The option values are literals of the written configs. TypeScript resolves the nearest node_modules first and reads the tsconfig field of a package manifest.
// @evidence contracts/testing.md#distinguishing-cases An edited config, a nearer package and a manifest that selects another file each change one input. An unrelated JSON file must not reload.
// @evidence contracts/testing.md#execution-ownership TestServeSessionReloadsExtendedConfigChange is a Go source-unit entry. snapshotGraphState calls the actual prepareDumpSnapshot state operation and completes its graph projection with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeSessionReloadsExtendedConfigChange(t *testing.T) {
  local := func(strict string) string {
    return `{ "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "strict": ` + strict + ` } }`
  }
  shared := func(implicit string) string {
    return `{ "compilerOptions": { "noImplicitAny": ` + implicit + ` } }`
  }
  for _, test := range []struct {
    name    string
    file    string
    text    string
    applied func(options *shimcore.CompilerOptions) bool
  }{
    {
      name:    "edited config",
      file:    "project/base.json",
      text:    local("false"),
      applied: func(options *shimcore.CompilerOptions) bool { return options.Strict.IsFalse() },
    },
    {
      name:    "nearer package",
      file:    "project/node_modules/@org/base/tsconfig.json",
      text:    shared("false"),
      applied: func(options *shimcore.CompilerOptions) bool { return options.NoImplicitAny.IsFalse() },
    },
    {
      name:    "manifest selecting another config",
      file:    "node_modules/@org/base/package.json",
      text:    `{ "name": "@org/base", "version": "1.0.0", "tsconfig": "two.json" }`,
      applied: func(options *shimcore.CompilerOptions) bool { return options.NoImplicitAny.IsFalse() },
    },
    {name: "unrelated file", file: "project/node_modules/@org/other.json", text: "{}"},
  } {
    t.Run(test.name, func(t *testing.T) {
      t.Parallel()
      root := t.TempDir()
      project := filepath.Join(root, "project")
      writeGraphFile(t, filepath.Join(project, "tsconfig.json"), `{ "extends": ["./base.json", "@org/base"], "include": ["src"] }`)
      writeGraphFile(t, filepath.Join(project, "base.json"), local("true"))
      writeGraphFile(t, filepath.Join(project, "src", "index.ts"), "export class Value {}\n")
      installed := filepath.Join(root, "node_modules", "@org", "base")
      writeGraphFile(t, filepath.Join(installed, "package.json"), `{ "name": "@org/base", "version": "1.0.0", "tsconfig": "one.json" }`)
      writeGraphFile(t, filepath.Join(installed, "one.json"), shared("true"))
      writeGraphFile(t, filepath.Join(installed, "two.json"), shared("false"))
      if err := os.MkdirAll(filepath.Join(project, "node_modules", "@org"), 0o755); err != nil {
        t.Fatal(err)
      }

      session, err := newGraphSession(project, "tsconfig.json")
      if err != nil {
        t.Fatal(err)
      }
      defer session.Close()
      if _, _, _, err := snapshotGraphState(session); err != nil {
        t.Fatal(err)
      }
      options := func() *shimcore.CompilerOptions { return session.compiler.Program().TSProgram.Options() }
      if !options().Strict.IsTrue() || !options().NoImplicitAny.IsTrue() {
        t.Fatal("the loaded program does not hold both extended configs")
      }

      writeGraphFile(t, filepath.Join(root, filepath.FromSlash(test.file)), test.text)
      if test.applied != nil {
        dump, mode, changed, err := snapshotGraphState(session)
        if err != nil {
          t.Fatal(err)
        }
        if dump == nil || mode != serveModeReload || !changed {
          t.Fatalf("answer = dump:%v mode:%q changed:%v, want a reload", dump != nil, mode, changed)
        }
        if !test.applied(options()) {
          t.Fatal("the reload keeps the older config")
        }
      }
      if dump, mode, changed, err := snapshotGraphState(session); err != nil || dump != nil || mode != serveModeUnchanged || changed {
        t.Fatalf("next answer = dump:%v mode:%q changed:%v err:%v, want unchanged", dump != nil, mode, changed, err)
      }
    })
  }
}
