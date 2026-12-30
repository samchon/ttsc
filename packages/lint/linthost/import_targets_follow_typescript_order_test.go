package linthost

import (
  "os"
  "path/filepath"
  "strconv"
  "testing"
)

// TestImportTargetsFollowTypeScriptOrder verifies the file an import path names
// among several candidates (#2417, #4041).
//
//  1. Put a file of every source extension beside a folder with an index file of
//     each. Resolve the name, remove the answer and repeat until none is left.
//  2. Resolve names that end in something like an extension.
//
// @evidence contracts/testing.md#behavioral-verification The index resolves over real directories.
// @evidence contracts/testing.md#independent-expectations The authored order is TypeScript's: sources before scripts and a file before a folder, and a script name stands for its source and then for the script with or without JSX.
// @evidence contracts/testing.md#distinguishing-cases Removing one winner at a time gives every extension a turn, and an exact file, its source, a dotted name and a dotted folder each compete.
// @evidence contracts/testing.md#execution-ownership One temporary directory per table, without a Program.
func TestImportTargetsFollowTypeScriptOrder(t *testing.T) {
  root := t.TempDir()
  extensions := []string{".ts", ".tsx", ".mts", ".cts", ".d.ts", ".d.mts", ".d.cts", ".js", ".jsx", ".mjs", ".cjs"}
  target := filepath.Join(root, "order", "x")
  var candidates []string
  for _, stem := range []string{target, filepath.Join(target, "index")} {
    for _, extension := range extensions {
      candidates = append(candidates, stem+extension)
      writeFile(t, stem+extension, "")
    }
  }
  // The file that was found leaves, wanted or not, so that each has its turn.
  for _, want := range candidates {
    got := newImportTargets().resolve(target)
    if got.path != want {
      t.Errorf("the target is %q, want %q", got.path, want)
    }
    if !got.ok {
      break
    }
    if err := os.Remove(got.path); err != nil {
      t.Fatal(err)
    }
  }
  if got := newImportTargets().resolve(target); got.ok {
    t.Errorf("an empty folder names %q", got.path)
  }

  for i, row := range []struct {
    asked, want string
    files       []string
  }{
    {asked: "user.service", want: "user.service.ts", files: []string{"user.service.ts", "user.ts"}},
    {asked: "style.css", want: "style.css.ts", files: []string{"style.css.ts"}},
    {asked: "style.css", want: "style.css", files: []string{"style.css"}},
    {asked: "next.config", want: "next.config/index.ts", files: []string{"next.config/index.ts"}},
    {asked: "main.js", want: "main.ts", files: []string{"main.ts", "main.tsx", "main.d.ts", "main.js"}},
    {asked: "main.js", want: "main.tsx", files: []string{"main.tsx", "main.d.ts", "main.js"}},
    {asked: "main.js", want: "main.d.ts", files: []string{"main.d.ts", "main.js"}},
    {asked: "main.js", want: "main.js", files: []string{"main.js", "main.jsx", "main.mts"}},
    {asked: "main.js", want: "main.jsx", files: []string{"main.jsx", "main.js.ts", "main.js/index.ts"}},
    {asked: "main.jsx", want: "main.jsx", files: []string{"main.js", "main.jsx"}},
    {asked: "main.jsx", want: "main.js", files: []string{"main.js", "main.jsx.ts"}},
    {asked: "main.jsx", want: "main.tsx", files: []string{"main.ts", "main.tsx", "main.jsx"}},
    {asked: "main.jsx", want: "main.ts", files: []string{"main.ts", "main.d.ts", "main.jsx"}},
    {asked: "main.jsx", want: "main.d.ts", files: []string{"main.d.ts", "main.jsx"}},
    {asked: "main.mjs", want: "main.mts", files: []string{"main.mts", "main.d.mts", "main.mjs"}},
    {asked: "main.mjs", want: "main.d.mts", files: []string{"main.d.mts", "main.mjs"}},
    {asked: "main.cjs", want: "main.cts", files: []string{"main.cts", "main.d.cts", "main.cjs"}},
    {asked: "main.cjs", want: "main.d.cts", files: []string{"main.d.cts", "main.cjs"}},
    {asked: "main.mjs", files: []string{"main.ts", "main.js", "main.jsx", "main.cjs"}},
    {asked: "absent.js", files: []string{"main.ts"}},
  } {
    directory := filepath.Join(root, strconv.Itoa(i))
    for _, file := range row.files {
      writeFile(t, filepath.Join(directory, filepath.FromSlash(file)), "")
    }
    want := ""
    if row.want != "" {
      want = filepath.Join(directory, filepath.FromSlash(row.want))
    }
    if got := newImportTargets().resolve(filepath.Join(directory, row.asked)); got.ok != (want != "") || got.path != want {
      t.Errorf("%s among %v is %q, want %q", row.asked, row.files, got.path, want)
    }
  }
}
