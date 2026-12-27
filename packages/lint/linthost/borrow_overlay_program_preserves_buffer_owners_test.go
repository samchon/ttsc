package linthost

import (
  "path/filepath"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestBorrowOverlayProgramPreservesBufferOwners verifies that an editor
// command cannot turn a derived spelling into a dirty document (#3163).
//
//  1. Hold a buffer under its own path and the compiler's path.
//  2. Borrow the Program for a pass under the compiler's path.
//  3. Check the live buffer registry during the pass, restore the Program
//     and discard the only editor buffer.
//  4. Interrupt the initial update before it can return its cleanup function.
//
// @evidence contracts/testing.md#behavioral-verification A real resident generation reads the command's text while the editor answers heldText separately.
// @evidence contracts/testing.md#independent-expectations The editor opened only one named buffer. Its text differs from both the disk and the command pass.
// @evidence contracts/testing.md#distinguishing-cases The target has an override without a direct owner. Restoring text alone leaves a phantom editor document.
// @evidence contracts/testing.md#execution-ownership The unit owns the in-memory project, the buffer and the borrowed generation. No external editor runs.
func TestBorrowOverlayProgramPreservesBufferOwners(t *testing.T) {
  root := memoryProjectRoot(t)
  opts := residentEditor(t, root)
  cache, editor := opts.resident.programs, opts.resident.editor
  disk := driver.NewOverlayFS(osvfs.FS())
  editor.overlay = driver.NewOverlayFS(disk)
  target := filepath.Join(root, "main.ts")
  opened := filepath.Join(root, "alias.ts")
  uri := lintTestFileURI(t, target)
  const saved = "export const value = 0;"
  const dirty = "export const value = 1;"
  const pass = "export const value = 2;"
  disk.Set(filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[]},"files":["main.ts"]}`)
  disk.Set(target, saved)
  resident, diagnostics, _, err := cache.acquire(opts)
  if err != nil || resident == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %+v", err, diagnostics)
  }
  editor.hold(opened, dirty, []string{target})
  cache.applyKnownSources([]string{target})
  before := resident.tsProgram
  func() {
    prog, restore, release, code := borrowOverlayProgram(opts, target, pass, &Engine{})
    defer release()
    defer restore()
    if code != 0 || prog != resident || prog.sourceFileByPath(target).Text() != pass {
      t.Fatal("borrowed Program missed the command pass")
    }
    if _, known := editor.heldText(uri); known {
      t.Error("command pass registered a dirty buffer")
    }
  }()
  if _, known := editor.heldText(uri); known || len(editor.overlaid) != 1 {
    t.Error("restoring the pass invented a buffer owner")
  }
  if text, ok := editor.overlay.Get(target); !ok || text != dirty || resident.tsProgram != before || resident.sourceFileByPath(target).Text() != dirty {
    t.Fatal("restoration lost the prior overlay or Program")
  }
  editor.syncOverlays(cache, nil)
  if _, ok := editor.overlay.Get(target); ok || resident.sourceFileByPath(target).Text() != saved {
    t.Error("discarding the only buffer did not reveal the saved source")
  }
  before = resident.tsProgram
  func() {
    original := resident.process
    defer func() {
      resident.process = original
      if fault := recover(); fault != "interrupted update" {
        t.Errorf("unexpected update failure %v", fault)
      }
    }()
    resident.process = &lintProcess{wrapHost: func(shimcompiler.CompilerHost) shimcompiler.CompilerHost {
      panic("interrupted update")
    }}
    borrowOverlayProgram(opts, target, pass, &Engine{})
  }()
  if _, ok := editor.overlay.Get(target); ok || resident.tsProgram != before || len(editor.overlaid) != 0 {
    t.Error("interrupted update left command state behind")
  }
}
