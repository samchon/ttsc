package linthost

import (
  "path/filepath"
  "testing"
)

// TestEditorFollowsMissingResolutionInputs verifies that unsaved files can
// change resolution before the editor reports a disk write (#3355).
//
//  1. Resolve a directory import through its index and edit the importer
//     without changing that lookup.
//  2. Add an unsaved manifest and then a higher-priority source. Compare
//     each selection and each withdrawal with a fresh editor.
//  3. Remove the import and check that its earlier probes no longer cause
//     a reload. Restore the import while the buffer is still open.
//  4. Add and withdraw a config that precedes the implicit JSON suffix.
//
// @evidence contracts/testing.md#behavioral-verification Each snapshot synchronizes real editor buffers and acquires the resident Program to observe its source selection.
// @evidence contracts/testing.md#independent-expectations A sibling TypeScript source precedes directory resolution, and the manifest selects a declaration ahead of the index. A separate editor resolves each snapshot from scratch. Relative extends tries its literal name before adding .json.
// @evidence contracts/testing.md#distinguishing-cases A never-read file, a previously missing candidate and a retired lookup distinguish selective reuse from unconditional reload or stale selection. TestEditorTracksResolutionInputsOutsideSources covers edits to existing documents.
// @evidence contracts/testing.md#execution-ownership This Go package test drives the in-process editor cache over a temporary project without starting a language server.
func TestEditorFollowsMissingResolutionInputs(t *testing.T) {
  root := t.TempDir()
  main := filepath.Join(root, "src", "main.ts")
  index := filepath.Join(root, "dep", "index.d.ts")
  two := filepath.Join(root, "dep", "two.d.ts")
  source := filepath.Join(root, "dep.ts")
  const importing = `import { dep } from "../dep"; export { dep };`
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"extends":"./base","compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler"},"files":["src/main.ts"]}`)
  writeFile(t, filepath.Join(root, "base.json"), `{"compilerOptions":{"strict":false}}`)
  writeFile(t, main, importing)
  writeFile(t, index, "export declare const dep: 1;")
  writeFile(t, two, "export declare const dep: 2;")

  edit := serveOverlay{URI: lintTestFileURI(t, main), Text: importing + "\n"}
  manifest := serveOverlay{URI: lintTestFileURI(t, filepath.Join(root, "dep", "package.json")), Text: `{"types":"./two.d.ts"}`}
  preferred := serveOverlay{URI: lintTestFileURI(t, source), Text: "export const dep = 3;"}
  unrelated := serveOverlay{URI: lintTestFileURI(t, filepath.Join(root, "src", "other.ts")), Text: "export {};"}
  acquire := func(opts *lspCommandOptions, buffers ...serveOverlay) *program {
    t.Helper()
    cache := opts.resident.programs
    opts.resident.editor.syncOverlays(cache, buffers)
    p, diags, _, err := cache.acquire(opts)
    if err != nil || p == nil || len(diags) != 0 {
      t.Fatalf("acquire: %v %+v", err, diags)
    }
    return p
  }
  opts := residentEditor(t, root)
  check := func(step, want string, buffers ...serveOverlay) *program {
    t.Helper()
    warm := acquire(opts, buffers...)
    fresh := residentEditor(t, root)
    defer fresh.resident.programs.invalidate()
    cold := acquire(fresh, buffers...)
    for _, file := range []string{index, two, source} {
      if selected := cold.sourceFileByPath(file) != nil; selected != (file == want) {
        t.Fatalf("%s: cold selection of %s = %t, want only %q", step, file, selected, want)
      }
      if selected := warm.sourceFileByPath(file) != nil; selected != (file == want) {
        t.Fatalf("%s: warm selection of %s = %t, want only %q", step, file, selected, want)
      }
    }
    return warm
  }

  first := check("initial", index).tsProgram
  if acquire(opts, unrelated).tsProgram != first {
    t.Fatal("an unrelated buffer discarded the Program")
  }
  check("same import", index, edit)
  check("new manifest", two, edit, manifest)
  check("new source", source, edit, manifest, preferred)
  check("discarded source", two, edit, manifest)
  check("discarded manifest", index, edit)
  detached := serveOverlay{URI: edit.URI, Text: "export {};"}
  retired := check("removed import", "", detached).tsProgram
  if acquire(opts, detached, manifest, preferred).tsProgram != retired {
    t.Fatal("a retired lookup discarded the Program")
  }
  if check("restored import", source, manifest, preferred).tsProgram.Options().Strict.IsTrue() {
    t.Fatal("expected the saved base config")
  }
  literal := serveOverlay{URI: lintTestFileURI(t, filepath.Join(root, "base")), Text: `{"compilerOptions":{"strict":true}}`}
  if !acquire(opts, manifest, preferred, literal).tsProgram.Options().Strict.IsTrue() {
    t.Fatal("a new literal config did not replace the suffixed fallback")
  }
  if acquire(opts, manifest, preferred).tsProgram.Options().Strict.IsTrue() {
    t.Fatal("discarding the literal config kept its options")
  }
}
