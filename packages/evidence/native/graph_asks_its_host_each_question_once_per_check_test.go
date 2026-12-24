package evidence

import (
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// questionInputs counts every question a Check asks its host. Two spellings of
// the separator are one question.
type questionInputs struct {
  memoryInputs
  asked map[string]int
}

func (inputs questionInputs) count(operation, name string) {
  inputs.asked[operation+" "+filepath.FromSlash(name)]++
}

func (inputs questionInputs) ReadFile(name string) ([]byte, error) {
  inputs.count("read", name)
  return inputs.memoryInputs.ReadFile(name)
}

func (inputs questionInputs) Stat(name string) (os.FileInfo, error) {
  inputs.count("stat", name)
  return inputs.memoryInputs.Stat(name)
}

func (inputs questionInputs) Lstat(name string) (os.FileInfo, error) {
  inputs.count("lstat", name)
  return inputs.memoryInputs.Lstat(name)
}

func (inputs questionInputs) ReadDir(name string) ([]os.DirEntry, error) {
  inputs.count("list", name)
  return inputs.memoryInputs.ReadDir(name)
}

func (inputs questionInputs) Readlink(name string) (string, error) {
  inputs.count("readlink", name)
  return inputs.memoryInputs.Readlink(name)
}

func (inputs questionInputs) EvalSymlinks(name string) (string, error) {
  inputs.count("resolve", name)
  return inputs.memoryInputs.EvalSymlinks(name)
}

func (inputs questionInputs) WalkDir(name string, visit fs.WalkDirFunc) error {
  return rule.WalkProjectInputs(inputs, name, visit)
}

// TestGraphAsksItsHostEachQuestionOncePerCheck verifies one Check never asks
// its host the same thing twice, and the next Check asks everything again.
//
// Each population listed its own base and resolved every ancestor of it, so two
// populations of one root listed that root twice. A module behind a rooted
// entry was also read once to refuse the kept evaluation and once more to
// evaluate (#2624).
//
//  1. Let a Markdown claim, a wider Markdown reference, a TypeScript claim, a
//     Prisma reference and a rooted TypeScript reference share one workspace.
//  2. Check, rename an export behind the rooted entry, then add a document.
//  3. Require one ask per question in every Check, and each edit in its findings.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check runs with a reader that counts each operation and name. No count exceeds one, the project root and the rooted entry are asked about in every Check, and the findings name what the last edit introduced.
// @evidence contracts/testing.md#independent-expectations One question has one answer while a Check runs, so one ask suffices whatever the populations are. The edits author the names that the findings must gain.
// @evidence contracts/testing.md#distinguishing-cases Two globs of one Markdown base, two artifact kinds of one base and two bases below one ancestor repeat different questions. A Check without an earlier evaluation, one that refuses it because of a moved module and one with a new document differ. An answer that outlived its Check would hide both edits.
// @evidence contracts/testing.md#execution-ownership TestGraphAsksItsHostEachQuestionOncePerCheck is a Go unit entry in the native test process. Its files exist in memory only and no Prisma file matches, so no process is asked.
func TestGraphAsksItsHostEachQuestionOncePerCheck(t *testing.T) {
  const config = `{"claims":[
    {"type":"markdown","files":["docs/*.md"],"symbol":"h2","reference":{"type":"markdown","files":["**/*.md"],"symbol":"h2"}},
    {"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":[
      {"type":"prisma","files":["schema/*.prisma"],"symbol":"model"},
      {"type":"typescript","root":"../api","files":["index.ts"],"symbol":"property"}
    ]}
  ]}`
  project := newMemoryProject("project", map[string]string{
    "project/docs/guide.md": "## Guide {#guide}\n",
    "project/src/run.ts":    "export function run(): void {}\n",
    "api/index.ts":          "export * from './value';\n",
    "api/value.ts":          "export const openingValue = 1;\n",
  })
  workspace := filepath.Dir(project.root)
  entry := filepath.Join(workspace, "api", "index.ts")
  for _, step := range []struct {
    name, file, content, gained string
  }{
    {"the first check", "", "", "openingValue"},
    {"a renamed export", filepath.Join(workspace, "api", "value.ts"), "export const renamedValue = 1;\n", "renamedValue"},
    {"a new document", filepath.Join(project.root, "docs", "late.md"), "## Late {#late}\n", "docs/late.md#late"},
  } {
    if step.file != "" {
      project.inputs.write(step.file, step.content)
    }
    inputs := questionInputs{memoryInputs: project.inputs, asked: map[string]int{}}
    project.reader = inputs
    messages := strings.Join(project.check(config, rule.SeverityError).messages, "\n")
    if !strings.Contains(messages, step.gained) {
      t.Errorf("%s: no finding names %s:\n%s", step.name, step.gained, messages)
    }
    for question, count := range inputs.asked {
      if count != 1 {
        t.Errorf("%s: asked %d times: %s", step.name, count, question)
      }
    }
    for _, question := range []string{"list " + project.root, "read " + entry} {
      if inputs.asked[question] == 0 {
        t.Errorf("%s: never asked: %s", step.name, question)
      }
    }
  }
}
