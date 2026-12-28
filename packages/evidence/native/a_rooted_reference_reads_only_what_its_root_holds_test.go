package evidence

import (
  "encoding/json"
  "io/fs"
  "maps"
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// circlingInputs resolves the links of two folders to each other.
type circlingInputs struct {
  linkedInputs
  left, right string
}

func (inputs circlingInputs) EvalSymlinks(name string) (string, error) {
  switch filepath.Clean(name) {
  case inputs.left:
    return inputs.right, nil
  case inputs.right:
    return inputs.left, nil
  }
  return inputs.linkedInputs.EvalSymlinks(name)
}

func (inputs circlingInputs) WalkDir(name string, visit fs.WalkDirFunc) error {
  return rule.WalkProjectInputs(inputs, name, visit)
}

/**
 * Verifies a rooted reference refuses a root that it cannot settle, and every
 * module whose folder it cannot place inside that root.
 *
 * The root is the boundary of what the claim answers for. A module read from
 * elsewhere would add obligations that no reader of the configuration expects.
 *
 * 1. Give the reference a root that is absent, a file, or behind links that end nowhere.
 * 2. Give it an entry and a re-export whose links leave the root or never settle.
 * 3. Require one message with the cause of each, and an obligation without them.
 * 4. Require that obligation from the Program's copy of the file, which the Program names through the chain.
 *
 * @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over a tree in memory with links, and each row requires its complete list of messages.
 * @evidence contracts/testing.md#independent-expectations Each cause follows from the tree. A chain of 35 links is longer than the 32 that the rule documents and shorter than the 40 that Linux follows, so the Program's source behind it is `api/value.ts` with unsaved text.
 * @evidence contracts/testing.md#distinguishing-cases An absent root, a file, an endless chain and two folders that resolve to each other fail before a module is read. An entry linked to another folder leaves the root, while the chain of the re-export ends inside it, so each names its own cause. The Program's copy exports `far` where the disk has `value`.
 * @evidence contracts/testing.md#execution-ownership TestARootedReferenceReadsOnlyWhatItsRootHolds is a Go unit entry that creates no link on the disk.
 */
func TestARootedReferenceReadsOnlyWhatItsRootHolds(t *testing.T) {
  files := map[string]string{
    "api/escape.ts":        "export const escape = 1;\n",
    "api/index.ts":         "export * from '../project/far/value';\n",
    "api/value.ts":         "export const value = 1;\n",
    "outside/escape.ts":    "export const escape = 1;\n",
    "project/src/view.ts":  "export function view(): void {}\n",
    "project/far/value.ts": "export const far = 1;\n",
  }
  for _, c := range []struct{ name, root, files, want string }{
    {"a readable root", "../api", "value.ts", "Missing acknowledgement for 'far'"},
    {"an absent root", "../absent", "value.ts", "could not read TypeScript reference root '../absent': "},
    {"a file", "../api/value.ts", "value.ts", "could not read TypeScript reference root '../api/value.ts': the path names a file. Select"},
    {"a chain of links", "../hop34", "value.ts", "found no directory at the end of the typescript root '../hop34'"},
    {"two folders that resolve to each other", "../left", "value.ts", "found no directory at the end of the typescript root '../left'"},
    {"an entry linked to another folder", "../api", "escape.ts", "could not load TypeScript module '../api/escape.ts': the re-export leaves the explicitly configured root"},
    {"a re-export behind the chain", "../api", "index.ts", "its path passes through a chain of links longer than this rule follows"},
  } {
    t.Run(c.name, func(t *testing.T) {
      tree := newMemoryProject("", files)
      at := func(relative string) string { return filepath.Join(tree.root, filepath.FromSlash(relative)) }
      tree.inputs.directory(at("left"))
      tree.inputs.directory(at("right"))
      linked := linkedInputs{memoryInputs: tree.inputs, links: map[string]string{}, kernel: linkKernels[0]}
      chain := linked.chain(tree.root, at("api"), 35)
      linked.links[at("api/escape.ts")] = at("outside/escape.ts")
      linked.links[at("project/far")] = chain[len(chain)-1]

      sources := []*shimast.SourceFile{}
      for _, relative := range slices.Sorted(maps.Keys(files)) {
        if inside, _ := filepath.Match("project/*/*.ts", relative); inside {
          sources = append(sources, shimparser.ParseSourceFile(
            shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(at(relative))},
            files[relative],
            shimcore.ScriptKindTS,
          ))
        }
      }
      reporter := &capturedProjectReporter{}
      context := rule.NewProjectContext(
        rule.ProjectIdentity{PhysicalProjectRoot: at("project")}, sources, nil, rule.SeverityError,
        json.RawMessage(`{"claims":[{"type":"typescript","files":["src/*.ts"],"symbol":"function","reference":{"type":"typescript","root":"`+c.root+`","files":["`+c.files+`"],"symbol":"property"}}]}`),
        reporter,
      )
      context.Inputs = circlingInputs{linkedInputs: linked, left: at("left"), right: at("right")}
      graphRule{}.Check(context)
      assertReported(t, reporter.messages, c.want)
    })
  }
}
