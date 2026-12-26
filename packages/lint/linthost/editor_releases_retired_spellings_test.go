package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEditorReleasesRetiredSpellings verifies the editor owns the dirty text
// while a Program owns the extra names that reach it (#3162).
//
//  1. Associate a dirty buffer with a spelling of the first generation.
//  2. Invalidate the Program and load a project where both paths now name
//     separate sources. Read each tree and inspect the retained spellings.
//  3. Discard each buffer in turn while the editor holds the other one.
//
// @evidence contracts/testing.md#behavioral-verification Program reacquisition reads through the real editor overlay and synchronization updates the cached sources.
// @evidence contracts/testing.md#independent-expectations The lower overlay supplies the saved bytes. The surviving editor path alone owns the new text.
// @evidence contracts/testing.md#distinguishing-cases Two names once shared one buffer. After the split one name has its own text, first saved and then unsaved.
// @evidence contracts/testing.md#execution-ownership Two in-memory overlays model the change of ownership. No system links or editor process are required.
func TestEditorReleasesRetiredSpellings(t *testing.T) {
  root := memoryProjectRoot(t)
  opts := residentEditor(t, root)
  cache, editor := opts.resident.programs, opts.resident.editor
  disk := driver.NewOverlayFS(osvfs.FS())
  editor.overlay = driver.NewOverlayFS(disk)
  config := filepath.Join(root, "tsconfig.json")
  old := filepath.Join(root, "old.ts")
  opened := filepath.Join(root, "opened.ts")
  const saved = "export const old = 1;"
  const dirty = "export const opened = 2;"
  const own = "export const old = 3;"
  disk.Set(config, `{"compilerOptions":{"noLib":true,"types":[]},"files":["old.ts"]}`)
  disk.Set(old, saved)
  acquire := func() *program {
    t.Helper()
    p, diagnostics, _, err := cache.acquire(opts)
    if err != nil || len(diagnostics) != 0 || p == nil {
      t.Fatalf("acquire: %v %+v", err, diagnostics)
    }
    return p
  }
  acquire()
  editor.hold(opened, dirty, []string{old})
  cache.invalidate()
  disk.Set(config, `{"compilerOptions":{"noLib":true,"types":[]},"files":["old.ts","opened.ts"]}`)
  disk.Set(opened, "export const opened = 1;")
  current := acquire()
  if file := current.sourceFileByPath(old); file == nil || file.Text() != saved {
    t.Error("retired spelling shadowed the saved source")
  }
  if file := current.sourceFileByPath(opened); file == nil || file.Text() != dirty || len(editor.overlaid[opened].paths) != 1 {
    t.Error("the surviving buffer lost its text or kept retired names")
  }
  editor.hold(opened, dirty, []string{old})
  editor.hold(old, own, nil)
  if !editor.syncOverlays(cache, nil, lintTestFileURI(t, old)) {
    t.Fatal("directly held buffer was forgotten")
  }
  if text, ok := editor.overlay.Get(old); !ok || text != own {
    t.Error("discarding an alias cleared a directly held buffer")
  }
  if file := current.sourceFileByPath(old); file == nil || file.Text() != own {
    t.Error("the surviving direct buffer did not reach the compiler")
  }
  editor.hold(opened, dirty, []string{old})
  if text, ok := editor.overlay.Get(old); !ok || text != own {
    t.Error("an inferred spelling shadowed a direct buffer")
  }
  if !editor.syncOverlays(cache, nil, lintTestFileURI(t, opened)) {
    t.Fatal("linked buffer was forgotten")
  }
  if file := current.sourceFileByPath(old); file == nil || file.Text() != dirty {
    t.Error("discarding a direct buffer cleared a surviving alias")
  }
}
