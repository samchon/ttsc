//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "testing"
)

// TestEditorPrioritizesOverlayOwners verifies that a source reached by two
// indirect buffers has one stable owner until a direct buffer opens (#3570).
//
//  1. Open the first alias, then open and edit the later alias.
//  2. Open the direct document, edit the first alias and close the document.
//  3. Drop each winning alias and check both cold input orders.
//
// @evidence contracts/testing.md#behavioral-verification Real resident source text follows buffer ownership across synchronization and cold loads.
// @evidence contracts/testing.md#independent-expectations The direct name has priority. Among aliases a precedes z, and the last close exposes saved bytes.
// @evidence contracts/testing.md#distinguishing-cases Opening the second alias separately forces a later write without relying on randomized map iteration. Editing a shadowed buffer preserves the parsed generation.
// @evidence contracts/testing.md#execution-ownership Two linked directories and a single saved source belong to a temporary in-process project.
func TestEditorPrioritizesOverlayOwners(t *testing.T) {
  root := realProjectPath(t.TempDir())
  target := filepath.Join(root, "real", "dep.ts")
  const saved = "export const dep = 0;"
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true,"types":[]},"files":["real/dep.ts"]}`)
  writeFile(t, target, saved)
  linked := func(dir, text string) serveOverlay {
    link := filepath.Join(root, dir)
    linkWorkspaceDirectory(t, link, filepath.Dir(target))
    return serveOverlay{URI: lintTestFileURI(t, filepath.Join(link, "dep.ts")), Text: text}
  }
  a := linked("a", "export const dep = 1;")
  z := linked("z", "export const dep = 2;")
  direct := serveOverlay{URI: lintTestFileURI(t, target), Text: "export const dep = 3;"}
  check := func(opts *lspCommandOptions, want string, buffers ...serveOverlay) *program {
    t.Helper()
    cache := opts.resident.programs
    opts.resident.editor.syncOverlays(cache, buffers)
    p, diagnostics, _, err := cache.acquire(opts)
    if err != nil || p == nil || len(diagnostics) != 0 {
      t.Fatalf("acquire: %v %+v", err, diagnostics)
    }
    file := p.sourceFileByPath(target)
    if file == nil {
      t.Fatal("missing configured source")
    }
    if file.Text() != want {
      t.Fatalf("wrong overlay owner: got %q, want %q", file.Text(), want)
    }
    return p
  }
  opts := residentEditor(t, root)
  before := check(opts, a.Text, a).tsProgram
  check(opts, a.Text, a, z)
  z.Text = "export const dep = 4;"
  if check(opts, a.Text, z, a).tsProgram != before {
    t.Fatal("a shadowed alias forced a new generation")
  }
  check(opts, direct.Text, direct, z, a)
  a.Text = "export const dep = 5;"
  check(opts, direct.Text, a, direct, z)
  check(opts, a.Text, z, a)
  check(opts, z.Text, z)
  check(opts, saved)
  check(residentEditor(t, root), a.Text, z, a)
  check(residentEditor(t, root), a.Text, a, z)
}
