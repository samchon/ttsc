package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestLoadProgramRestoresTheConfigOwnerOfAGeneratedWrapper verifies a Program
// loaded through a generated wrapper names the config that the wrapper stands
// for.
//
// A host hands over a wrapper that extends the project's own config. What the
// compiler resolves against its config path, such as automatic type packages,
// has to start at the project, not at the wrapper's temporary folder. Only an
// invocation that states the owner may move it: an environment variable left
// from an outer process says nothing about this load.
//
//  1. Load a wrapper with a stated owner, directly and through a cold and a resident LSP request.
//  2. Assert every Program carries the path of the owner.
//  3. Load it without a stated owner and assert it keeps the path of the wrapper.
//  4. State a relative owner and assert the load refuses it.
//
// @evidence contracts/testing.md#behavioral-verification Generated JSON wrapper ownership is observed on the Programs that the direct, cold LSP and resident loads return.
// @evidence contracts/testing.md#independent-expectations The authored owner and wrapper paths fix each expected ConfigFilePath, and the rejection is the literal relative-path error.
// @evidence contracts/testing.md#distinguishing-cases A stated owner stands beside an ambient-only environment, and an absolute owner beside a relative one.
// @evidence contracts/testing.md#execution-ownership JSON extends parsing and in-process cold and resident acquisition execute directly on temporary sources; reading the environment starts no process.
func TestLoadProgramRestoresTheConfigOwnerOfAGeneratedWrapper(t *testing.T) {
  root := t.TempDir()
  owner := filepath.Join(root, "tsconfig.json")
  writeFile(t, owner, `{ "compilerOptions": { "skipDefaultLibCheck": true }, "files": ["main.ts"] }`)
  writeFile(t, filepath.Join(root, "main.ts"), "export const a = 1;\n")
  wrapper := filepath.Join(t.TempDir(), "tsconfig.json")
  writeFile(t, wrapper, fmt.Sprintf(`{"extends":%q}`, filepath.ToSlash(owner)))
  t.Setenv(semanticConfigPathEnv, owner)

  check := func(name string, prog *program, diagnostics int, err error, want string) {
    t.Helper()
    if err != nil {
      t.Fatalf("%s: %v", name, err)
    }
    if diagnostics != 0 {
      t.Fatalf("%s reported %d diagnostics", name, diagnostics)
    }
    if got := string(prog.tsProgram.Options().ConfigFilePath); got != shimtspath.ResolvePath(want) {
      t.Errorf("%s has config %q, want %q", name, got, shimtspath.ResolvePath(want))
    }
  }

  direct, diags, err := loadProgram(root, wrapper, loadProgramOptions{
    forceNoEmit:        true,
    semanticConfigPath: owner,
    process:            fixtureProcess,
  })
  if direct != nil {
    defer direct.close()
  }
  check("direct load", direct, len(diags), err, owner)

  options, ok := parseLSPCommandOptionsWithIO("lsp-diagnostics", []string{
    "--cwd", root,
    "--tsconfig", wrapper,
  }, os.Stderr)
  if !ok {
    t.Fatal("parseLSPCommandOptionsWithIO rejected the wrapper invocation")
  }
  cold, diags, closeCold, err := acquireProgram(options, false)
  if closeCold != nil {
    defer closeCold()
  }
  check("cold LSP load", cold, len(diags), err, owner)

  cache := newResidentProgramCache()
  defer cache.invalidate()
  resident, diags, _, err := cache.acquire(options)
  check("resident LSP load", resident, len(diags), err, owner)

  unstated, diags, err := loadProgram(root, wrapper, loadProgramOptions{forceNoEmit: true, process: fixtureProcess})
  if unstated != nil {
    defer unstated.close()
  }
  check("load without an owner", unstated, len(diags), err, wrapper)

  refused, _, err := loadProgram(root, wrapper, loadProgramOptions{semanticConfigPath: "relative.json"})
  if refused != nil {
    defer refused.close()
  }
  if err == nil || err.Error() != `linthost: semantic config path must be absolute: no absolute path: "relative.json"` {
    t.Fatalf("relative owner gives error %v", err)
  }
}
