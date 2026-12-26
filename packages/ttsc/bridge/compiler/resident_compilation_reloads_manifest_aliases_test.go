package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReloadsManifestAliases verifies that a JSON edit
// cannot keep a binding chosen by another name of that file (#3331).
//
//  1. Link a manifest and an imported JSON file in each direction.
//  2. Edit an independent copy and require an in-place update.
//  3. Remap the package import to a string, then back to a number. Report
//     only the imported JSON name and compare both answers with fresh tsc.
//
// @evidence contracts/testing.md#behavioral-verification Holds and Compile run on the same linked files as the independent command.
// @evidence contracts/testing.md#independent-expectations Only the string violates the reader's number annotation. Fresh tsc also checks each message and file list.
// @evidence contracts/testing.md#distinguishing-cases Each link direction hides the manifest name. Identical bytes in an unrelated file require neither a reload nor repeated manifest probes.
// @evidence contracts/testing.md#execution-ownership This Go unit supplies an in-memory filesystem and runs the compiler and upstream command in process.
func TestResidentCompilationReloadsManifestAliases(t *testing.T) {
  const manifest = "/project/package.json"
  const data = "/project/src/data.json"
  const copyName = "/project/src/copy.json"
  const number = `{"type":"module","imports":{"#left":"./src/a.ts"}}`
  const text = `{"type":"module","imports":{"#left":"./src/b.ts"}}`
  for _, link := range []string{manifest, data} {
    t.Run(link, func(t *testing.T) {
      project := newResidentProject(t, []string{"--noEmit"})
      project.configure(`"resolveJsonModule":true,"allowSyntheticDefaultImports":true,"declaration":false`)
      target := data
      if link == data {
        target = manifest
      }
      project.disk.links = map[string]string{link: target}
      project.disk.write(target, number)
      project.disk.write(copyName, number)
      project.disk.write("/project/src/a.ts", "export const value: number = 1;")
      project.disk.write("/project/src/b.ts", "export const value: string = 'b';")
      project.disk.write("/project/src/reader.ts", `import data from './data.json';
import copy from './copy.json';
import { value } from '#left';
export const n: number = value;
export { data, copy };`)
      if result := project.compile("number", ResidentChange{}); result.Status != 0 || !slices.Contains(result.ProgramFiles, data) {
        t.Fatalf("missing clean JSON import: %+v", result)
      }
      if member, same := project.host.Holds(copyName); !member || !same {
        t.Error("independent JSON copy was refused")
      }
      project.disk.asked = nil
      if member, same := project.host.Holds(data); member || same {
        t.Error("manifest alias was admitted as ordinary JSON")
      }
      if link == manifest && slices.Contains(project.disk.asked, "resolve "+manifest) {
        t.Error("a second JSON member repeated the manifest lookup")
      }
      project.disk.write(copyName, text)
      if result := project.compile("independent copy", ResidentChange{Complete: true, Paths: []string{copyName}}); result.Loaded {
        t.Error("ordinary JSON forced a reload")
      }
      change := ResidentChange{Complete: true, Paths: []string{data}}
      project.disk.write(data, text)
      if result := project.compile("string", change); !result.Loaded || !strings.Contains(result.Output, "TS2322") {
        t.Errorf("missed changed package binding: %+v", result)
      }
      project.disk.write(data, number)
      if result := project.compile("restored number", change); !result.Loaded || result.Status != 0 {
        t.Errorf("kept stale package binding: %+v", result)
      }
    })
  }
}
