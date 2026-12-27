//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "testing"
)

// TestEditorRealignsHeldOverlays verifies that a resident graph replacement
// learns and retires spellings for buffers the editor already sent (#3570).
//
//  1. Hold two files outside the Program and add a linked import to main.
//  2. Follow the cyclic imports present only in the held buffers.
//  3. Remove and re-add the import, comparing each snapshot to a cold load.
//  4. Drive the same sequence through edits to the saved importer.
//
// @evidence contracts/testing.md#behavioral-verification The editor and disk paths both update a resident Program. Assertions read the actual compiler trees and overlay contents.
// @evidence contracts/testing.md#independent-expectations Saved bytes differ from the authored buffers, and a second editor independently loads each snapshot.
// @evidence contracts/testing.md#distinguishing-cases The initial Program cannot know either alias. A retained text adds another edge and both spellings leave and return together. An unchanged request keeps the Program.
// @evidence contracts/testing.md#execution-ownership The in-process editor uses one temporary project per change source and a directory link or junction.
func TestEditorRealignsHeldOverlays(t *testing.T) {
  for _, mode := range []string{"editor", "disk"} {
    t.Run(mode, func(t *testing.T) {
      root := realProjectPath(t.TempDir())
      main := filepath.Join(root, "main.ts")
      real, alias := filepath.Join(root, "real"), filepath.Join(root, "alias")
      const detached = "export {};"
      const importing = `export { dep } from "./alias/dep";`
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler","preserveSymlinks":true},"files":["main.ts"]}`)
      writeFile(t, main, detached)
      writeFile(t, filepath.Join(real, "dep.ts"), "export const dep = 1;")
      writeFile(t, filepath.Join(real, "next.ts"), "export const dep = 2;")
      linkWorkspaceDirectory(t, alias, real)
      files := []string{"dep.ts", "next.ts"}
      buffers := []serveOverlay{
        {URI: lintTestFileURI(t, filepath.Join(real, files[0])), Text: `export { dep } from "./next";`},
        {URI: lintTestFileURI(t, filepath.Join(real, files[1])), Text: `import "./dep"; export const dep = 3;`},
      }
      opts := residentEditor(t, root)
      editor, cache := opts.resident.editor, opts.resident.programs
      acquire := func(options *lspCommandOptions) *program {
        t.Helper()
        p, diagnostics, _, err := options.resident.programs.acquire(options)
        if err != nil || p == nil || len(diagnostics) != 0 {
          t.Fatalf("acquire: %v %+v", err, diagnostics)
        }
        return p
      }
      editor.syncOverlays(cache, buffers)
      initial := acquire(opts)
      if initial.sourceFileByPath(filepath.Join(alias, files[0])) != nil {
        t.Fatal("unexpected initial import")
      }
      for step, text := range []string{importing, detached, importing} {
        var edits []serveOverlay
        if mode == "editor" {
          edits = []serveOverlay{{URI: lintTestFileURI(t, main), Text: text}}
        } else {
          writeFile(t, main, text)
        }
        if !editor.syncOverlays(cache, edits, buffers[0].URI, buffers[1].URI) {
          t.Fatal("lost a held buffer")
        }
        if mode == "disk" {
          cache.applyChanges([]string{main}, nil)
        }
        warm := acquire(opts)
        fresh := residentEditor(t, root)
        fresh.resident.editor.syncOverlays(fresh.resident.programs, append(edits, buffers...))
        cold := acquire(fresh)
        for i, file := range files {
          name := filepath.Join(alias, file)
          current, loaded := warm.sourceFileByPath(name), cold.sourceFileByPath(name)
          if text == detached {
            if _, set := editor.overlay.Get(name); set || current != nil || loaded != nil {
              t.Fatalf("retired spelling still selects %s", file)
            }
            continue
          }
          if current == nil || current.Text() != buffers[i].Text {
            t.Fatalf("resident graph missed held buffer for %s at step %d", file, step)
          }
          if loaded == nil || loaded.Text() != buffers[i].Text {
            t.Fatalf("fresh graph missed held buffer for %s at step %d", file, step)
          }
        }
        fresh.resident.programs.invalidate()
        before := warm.tsProgram
        if warm != initial || acquire(opts).tsProgram != before {
          t.Fatal("reloaded an editable graph or replaced an unchanged generation")
        }
      }
    })
  }
}
