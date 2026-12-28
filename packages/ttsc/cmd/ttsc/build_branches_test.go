package main

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// buildApplyErrorPlugin is the independently failing linked Program hook fixture.
//
// The owning branch test hands this actual implementation over with one
// transform entry. The zero-field value carries no expected
// response or compiler state; ApplyProgram owns its literal fixture error.
//
// Native private fixture grounds remain with the test; no fake public API
// or unsupported exported-host Evidence annotation is added.
// Common: Principled implementation: The driver receives this ProgramPlugin implementation for the command's real linked apply/emit failure branch.
// Common: Clear and simple design: A zero-field type supplies only the failing hook method and retains no auxiliary fixture state.
// Common: Prohibited implementation shortcuts: The test exercises a real linked hook rather than injecting a cached status or manufactured command stderr.
// Common: Meaningful documentation: Native prose identifies the entry and the separate literal error owner.
// Applicability: This empty carrier owns no processing algorithm, native OS boundary, reusable work or resource lease.
type buildApplyErrorPlugin struct{}

// ApplyProgram returns the literal build apply boom fixture cause.
//
// The real command's emission path invokes the linked hook. This fixture
// fails without altering its borrowed Program; the wrapper must propagate
// its independently authored cause and returned failure status.
//
// Native fixture grounds describe this actual hook, without Evidence tags.
// Common: Principled implementation: Returning the authored error exercises the actual linked hook error propagation used by the owning command test.
// Common: Clear and simple design: The fixture constructs one fixed error without inspecting or mutating the borrowed Program.
// Common: Prohibited implementation shortcuts: Neither wrapper output nor status is supplied by this fixture; assertions observe the command's own handling.
// Common: Meaningful documentation: Native prose states the exact error contribution and borrowed Program non-mutation.
// Applicability: The fixed in-process error return performs no native OS operation, processing traversal, reuse coordination or resource acquisition; its command caller owns the Program lease.
func (buildApplyErrorPlugin) ApplyProgram(*driver.Program, driver.PluginContext) error {
  return errors.New("build apply boom")
}

// TestBuildBranches verifies build setup, emission and manifest failures retain their status and causes.
//
// Setup and semantic failures precede emission, while manifest mkdir/write failures occur after a valid emit. The test observes the distinct returned causes and never claims that later publication failure rolls back emitted output; its writer failure uses a portable compiler diagnostic prefix.
//
// 1. Reject incomplete argv, failed cwd, missing config and invalid source/config.
// 2. Emit into a file-shaped outDir and exercise an actual failing linked hook.
// 3. Emit a valid project before forcing manifest parent-directory, manifest and provenance write failures.
//
// @evidence contracts/testing.md#behavioral-verification Direct runBuild checks status two plus setup/semantic/config/write causes and status three for linked apply, manifest mkdir/write and provenance write failures. It does not assert global output absence or rollback after publication errors.
// @evidence contracts/testing.md#independent-expectations Independent invalid assignment/module kind, a regular file named blocked, a literal hook error and manifest destinations rooted through index.ts or an existing directory define the failures. Could not write file is the portable TS diagnostic fragment, not an OS errno.
// @evidence contracts/testing.md#distinguishing-cases Bad flags/cwd/config, semantic mismatch, invalid module, file-shaped outDir, linked apply failure and three post-emit artifact failures preserve the existing branch matrix; positive manifest publication belongs to the aggregate family.
// @evidence contracts/testing.md#execution-ownership The owning build operation and real filesystem/compiler execute in the Go process, without a product child or build. Each call has a command of its own, and the failing hook comes with its entry. runBuild closes actual Programs and TempDir owns artifacts.
func TestBuildBranches(t *testing.T) {
  code, _, errText := captureCommand(t, func(c command) int {
    return c.runBuild([]string{"--cwd"})
  })
  if code != 2 || !strings.Contains(errText, "flag needs an argument") {
    t.Fatalf("bad flag mismatch: code=%d stderr=%q", code, errText)
  }
  code, _, errText = captureCommand(t, func(c command) int {
    c.getwd = failGetwd
    return c.runBuild(nil)
  })
  if code != 2 || !strings.Contains(errText, "cwd boom") {
    t.Fatalf("cwd error mismatch: code=%d stderr=%q", code, errText)
  }
  root := t.TempDir()
  code, _, errText = captureCommand(t, func(c command) int {
    return c.runBuild([]string{"--cwd", root, "--tsconfig", "missing.json"})
  })
  if code != 2 || !strings.Contains(errText, "tsconfig not found") {
    t.Fatalf("missing config mismatch: code=%d stderr=%q", code, errText)
  }

  writeCommandProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "module": "commonjs", "target": "es2020", "strict": true },
  "files": ["index.ts"]
}
`)
  writeCommandProjectFile(t, root, "index.ts", `const value: number = "text";
export { value };
`)
  code, _, errText = captureCommand(t, func(c command) int {
    return c.runBuild([]string{"--cwd", root, "--tsconfig", "tsconfig.json"})
  })
  if code != 2 || !strings.Contains(errText, "number") {
    t.Fatalf("semantic diagnostics mismatch: code=%d stderr=%q", code, errText)
  }

  writeCommandProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "module": "not-a-module-kind", "target": "es2020" },
  "files": ["index.ts"]
}
`)
  code, _, errText = captureCommand(t, func(c command) int {
    return c.runBuild([]string{"--cwd", root, "--tsconfig", "tsconfig.json"})
  })
  if code != 2 || !strings.Contains(errText, "not-a-module-kind") {
    t.Fatalf("invalid config mismatch: code=%d stderr=%q", code, errText)
  }

  writeCommandProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "module": "commonjs", "target": "es2020", "strict": true },
  "files": ["index.ts"]
}
`)
  writeCommandProjectFile(t, root, "index.ts", `export const value = 1;
`)
  writeCommandProjectFile(t, root, "blocked", `not a directory`)
  code, _, errText = captureCommand(t, func(c command) int {
    return c.runBuild([]string{"--cwd", root, "--tsconfig", "tsconfig.json", "--emit", "--outDir", "blocked"})
  })
  // The write fails because outDir is a regular file. Assert on the exit code
  // and the platform-agnostic TS5033 "Could not write file" diagnostic prefix,
  // not the OS errno, which differs by platform (POSIX ENOTDIR "not a
  // directory" vs Windows "The system cannot find the path specified").
  if code != 2 || !strings.Contains(errText, "Could not write file") {
    t.Fatalf("emit failure mismatch: code=%d stderr=%q", code, errText)
  }

  code, _, errText = captureCommand(t, func(c command) int {
    c.plugins = &[]driver.PluginEntry{{Name: "error", Stage: "transform", Plugin: buildApplyErrorPlugin{}}}
    return c.runBuild([]string{"--cwd", root, "--tsconfig", "tsconfig.json", "--emit", "--outDir", "dist"})
  })
  if code != 3 || !strings.Contains(errText, "build apply boom") {
    t.Fatalf("linked apply failure mismatch: code=%d stderr=%q", code, errText)
  }
  // Provenance needs the hook before the emit, so its failure ends the build
  // without a record that the launcher could take for a result.
  provenance := filepath.Join(root, "provenance.json")
  code, _, errText = captureCommand(t, func(c command) int {
    c.plugins = &[]driver.PluginEntry{{Name: "error", Stage: "transform", Plugin: buildApplyErrorPlugin{}}}
    return c.runBuild([]string{"--cwd", root, "--emit", "--outDir", "dist", "--emit-provenance-json", provenance})
  })
  if _, err := os.Stat(provenance); code != 3 || !strings.Contains(errText, "provenance failed: build apply boom") || !os.IsNotExist(err) {
    t.Fatalf("provenance hook mismatch: code=%d stderr=%q record=%v", code, errText, err)
  }

  code, _, errText = captureCommand(t, func(c command) int {
    return c.runBuild([]string{
      "--cwd", root,
      "--tsconfig", "tsconfig.json",
      "--emit",
      "--outDir", "dist",
      "--manifest", filepath.Join(root, "index.ts", "manifest.json"),
    })
  })
  if code != 3 || !strings.Contains(errText, "manifest mkdir failed") {
    t.Fatalf("manifest mkdir mismatch: code=%d stderr=%q", code, errText)
  }
  code, _, errText = captureCommand(t, func(c command) int {
    return c.runBuild([]string{
      "--cwd", root,
      "--tsconfig", "tsconfig.json",
      "--emit",
      "--outDir", "dist",
      "--manifest", root,
    })
  })
  if code != 3 || !strings.Contains(errText, "manifest write failed") {
    t.Fatalf("manifest write mismatch: code=%d stderr=%q", code, errText)
  }

  // The launcher reuses emitted files only with their provenance, so a build
  // that could not record it does not pass for a successful one.
  for _, mode := range []string{"--emit", "--noEmit"} {
    code, _, errText = captureCommand(t, func(c command) int {
      return c.runBuild([]string{"--cwd", root, mode, "--outDir", "dist", "--emit-provenance-json", root})
    })
    if code != 3 || !strings.Contains(errText, "provenance write failed") {
      t.Fatalf("%s: provenance write mismatch: code=%d stderr=%q", mode, code, errText)
    }
  }
}
