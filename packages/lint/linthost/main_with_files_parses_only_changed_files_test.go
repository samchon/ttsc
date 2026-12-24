package linthost

import (
  "bytes"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// keptFiles is a host that keeps the files of its last command by base name.
type keptFiles struct {
  cache *shimcompiler.ParsedFileCache
  files map[string]*shimast.SourceFile
}

func (k *keptFiles) Cache() *shimcompiler.ParsedFileCache { return k.cache }

func (k *keptFiles) Keep(files []*shimast.SourceFile) {
  k.files = map[string]*shimast.SourceFile{}
  for _, file := range files {
    k.files[filepath.Base(string(file.FileName()))] = file
  }
}

// TestMainWithFilesParsesOnlyChangedFiles verifies the commands of one host
// share the trees of unchanged files, because the playground runs a command for
// every pause in typing and only one file has changed by then (#2806).
//
//  1. Run each command over a project of two files.
//  2. Edit one file, and run the command again.
//  3. Require the same tree for the other file, and a new one for the edited.
//  4. Require the finding of the new text.
//
// @evidence contracts/testing.md#behavioral-verification The browser dispatcher runs each command that loads a Program, and the host receives the files that Program was built from.
// @evidence contracts/testing.md#independent-expectations A tree is parsed again exactly when its address changes. The authored edit names the one file whose text did.
// @evidence contracts/testing.md#distinguishing-cases Check, build and transform each share, the edited file does not, and MainWithIO owns the call without files.
// @evidence contracts/testing.md#execution-ownership The commands run in the Go process on one temporary project each.
func TestMainWithFilesParsesOnlyChangedFiles(t *testing.T) {
  runBesideOthers(t)
  for _, command := range []string{"check", "build", "transform"} {
    t.Run(command, func(t *testing.T) {
      root := seedLintProject(t, "import { other } from \"./other\";\nexport const main = other;\n")
      writeFile(t, filepath.Join(root, "src", "other.ts"), "export const other = 1;\n")
      seedLintRules(t, root, map[string]string{"no-var": "error"})
      args := []string{command, "--cwd", root, "--plugins-json", lintManifest(t)}
      if command == "transform" {
        args = append(args, "--file", filepath.Join("src", "main.ts"))
      }
      host := &keptFiles{cache: shimcompiler.NewParsedFileCache()}
      var stdout, stderr bytes.Buffer
      if code := MainWithFiles(args, &stdout, &stderr, host); code != 0 {
        t.Fatalf("code %d: %s", code, stderr.String())
      }
      before := host.files
      writeFile(t, filepath.Join(root, "src", "main.ts"), "import { other } from \"./other\";\nexport var main = other;\n")
      if code := MainWithFiles(args, &stdout, &stderr, host); code != 2 || !bytes.Contains(stderr.Bytes(), []byte("[no-var]")) {
        t.Fatalf("code %d without the finding of the edited text: %s", code, stderr.String())
      }
      if before["other.ts"] == nil || host.files["other.ts"] != before["other.ts"] {
        t.Error("an unchanged file was parsed again")
      }
      if host.files["main.ts"] == nil || host.files["main.ts"] == before["main.ts"] {
        t.Error("the edited file kept its old tree")
      }
    })
  }
}
