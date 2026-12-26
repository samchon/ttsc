package linthost

import (
  "path/filepath"
  "testing"
)

// TestEditorTracksResolutionInputsOutsideSources verifies that a discarded
// buffer stops selecting declarations and compiler options (#3324).
//
//  1. Start the editor with a dirty package manifest and inherited config.
//     The project imports the package but neither document.
//  2. Discard the buffers separately and compare each warm result with a
//     fresh editor. Equal text and unrelated buffers must keep the Program.
//  3. Remove and restore the import around a pending manifest edit. Borrow
//     the generation for a command before discarding that edit.
//
// @evidence contracts/testing.md#behavioral-verification The resident editor receives dirty snapshots and the next acquired Program supplies its declarations and options.
// @evidence contracts/testing.md#independent-expectations The two types fields and the inherited strict option specify each result independently of the fresh editor comparison.
// @evidence contracts/testing.md#distinguishing-cases An unseen manifest, a new TypeScript file and equal text preserve the generation. An import makes the same manifest relevant again. TestResidentManifestEditResolvesModulesAgain covers imported documents.
// @evidence contracts/testing.md#execution-ownership The Go package test uses local files and in-process caches. No daemon or editor process is started.
func TestEditorTracksResolutionInputsOutsideSources(t *testing.T) {
  root := t.TempDir()
  main := filepath.Join(root, "src", "main.ts")
  base := filepath.Join(root, "base.json")
  dep := filepath.Join(root, "dep", "package.json")
  one := filepath.Join(root, "dep", "one.d.ts")
  two := filepath.Join(root, "dep", "two.d.ts")
  const saved = `{"types":"./one.d.ts"}`
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"extends":"./base.json","compilerOptions":{"noLib":true,"types":[],"module":"ESNext","moduleResolution":"Bundler"},"files":["src/main.ts"]}`)
  writeFile(t, main, `import { dep } from "../dep"; export { dep };`)
  writeFile(t, base, `{"compilerOptions":{"strict":false}}`)
  writeFile(t, dep, saved)
  writeFile(t, one, "export declare const dep: 1;")
  writeFile(t, two, "export declare const dep: 2;")

  config := serveOverlay{URI: lintTestFileURI(t, base), Text: `{"compilerOptions":{"strict":true}}`}
  manifest := serveOverlay{URI: lintTestFileURI(t, dep), Text: `{"types":"./two.d.ts"}`}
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
  type selection struct{ one, two, strict bool }
  selected := func(p *program) selection {
    return selection{p.sourceFileByPath(one) != nil, p.sourceFileByPath(two) != nil, p.tsProgram.Options().Strict.IsTrue()}
  }
  opts := residentEditor(t, root)
  check := func(step string, want selection, buffers ...serveOverlay) *program {
    t.Helper()
    warm := acquire(opts, buffers...)
    cold := residentEditor(t, root)
    defer cold.resident.programs.invalidate()
    if got := selected(acquire(cold, buffers...)); got != want {
      t.Fatalf("%s: cold selection %+v, want %+v", step, got, want)
    }
    if got := selected(warm); got != want {
      t.Fatalf("%s: warm Program disagrees with a cold load: %+v, want %+v", step, got, want)
    }
    return warm
  }

  first := acquire(opts, manifest, config)
  if selected(first) != (selection{two: true, strict: true}) || first.sourceFileByPath(dep) != nil || first.sourceFileByPath(base) != nil {
    t.Fatal("expected both dirty documents to affect resolution without becoming sources")
  }
  generation := first.tsProgram
  unrelated := serveOverlay{URI: lintTestFileURI(t, filepath.Join(root, "other", "package.json")), Text: "{}"}
  unseen := serveOverlay{URI: lintTestFileURI(t, filepath.Join(root, "new.ts")), Text: "export {};"}
  if acquire(opts, manifest, config, unrelated, unseen).tsProgram != generation || acquire(opts, manifest, config).tsProgram != generation {
    t.Fatal("an unrelated buffer changed the generation")
  }
  check("discarded manifest", selection{one: true, strict: true}, config)
  disk := check("discarded base config", selection{one: true})
  generation = disk.tsProgram
  if acquire(opts, serveOverlay{URI: manifest.URI, Text: saved}).tsProgram != generation || acquire(opts).tsProgram != generation {
    t.Fatal("a buffer identical to the saved manifest changed the generation")
  }

  empty := serveOverlay{URI: lintTestFileURI(t, main), Text: "export {};"}
  detached := acquire(opts, empty)
  if selected(detached) != (selection{}) {
    t.Fatal("the package remained after removing its only import")
  }
  generation = detached.tsProgram
  if acquire(opts, empty, manifest).tsProgram != generation {
    t.Fatal("a manifest only an earlier generation read changed the Program")
  }
  restored := check("restored import", selection{two: true}, manifest)
  func() {
    borrowed, restore, release, code := borrowOverlayProgram(opts, main, empty.Text, &Engine{})
    defer release()
    defer restore()
    if code != 0 || borrowed != restored || selected(borrowed) != (selection{}) {
      t.Fatal("the borrowed generation did not remove the import")
    }
  }()
  check("discarded after import change", selection{one: true})
  check("edited base config", selection{one: true, strict: true}, config)
}
