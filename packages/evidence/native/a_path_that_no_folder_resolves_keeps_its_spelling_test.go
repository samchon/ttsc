package evidence

import (
  "errors"
  "path/filepath"
  "testing"
)

// aliasedInputs resolves only the paths it has an alias for.
type aliasedInputs struct {
  linkedInputs
  aliases map[string]string
}

func (inputs aliasedInputs) EvalSymlinks(name string) (string, error) {
  if alias, known := inputs.aliases[filepath.Clean(name)]; known {
    return alias, nil
  }
  return "", errors.New("refused")
}

/**
 * Verifies a path keeps its spelling when nothing relates it to the project or
 * resolves it.
 *
 * A path that was changed on the way would name a file nobody wrote, and the
 * diagnostic about it could not be repaired.
 *
 * 1. Relate an absolute path to a root without one, and a relative path to an absolute root.
 * 2. Relate a path that mixes separators to its root.
 * 3. Resolve a folder without an existing ancestor, and one behind a long chain of links.
 *
 * @evidence contracts/testing.md#behavioral-verification The path functions of the graph answer for paths and for a tree in memory, and each answer is compared whole.
 * @evidence contracts/testing.md#independent-expectations filepath.Rel documents that it relates no absolute path to a relative one. The other answers follow from the spelling of the input.
 * @evidence contracts/testing.md#distinguishing-cases Both directions of a mixed pair differ from a path below its root. Behind the chain, the host resolves no ancestor at first and then the parent of the workspace, whose alias must appear in the answer.
 * @evidence contracts/testing.md#execution-ownership TestAPathThatNoFolderResolvesKeepsItsSpelling is a Go unit entry that reads no disk.
 */
func TestAPathThatNoFolderResolvesKeepsItsSpelling(t *testing.T) {
  project := newMemoryProject("", map[string]string{"api/value.ts": "export const value = 1;\n"})
  file := filepath.ToSlash(filepath.Join(project.root, "api", "value.ts"))
  if got := projectRelativeDisplay("", file); got != file {
    t.Errorf("without a root, %q is displayed as %q", file, got)
  }
  if got := newTypeScriptLoader("", nil, project.inputReader()).projectPath(file); got != file {
    t.Errorf("without a root, %q is the module %q", file, got)
  }
  if got, inside := relativeProjectPath(project.root, "api/value.ts"); got != "" || inside {
    t.Errorf("a relative path is %q below an absolute root", got)
  }
  if got, inside := relativeProjectPath(filepath.ToSlash(project.root), filepath.ToSlash(project.root)+"/api\\value.ts"); got != "api/value.ts" || !inside {
    t.Errorf("a path with both separators is %q, %v", got, inside)
  }

  lost := filepath.ToSlash(filepath.Join(project.root, "lost"))
  if got, settled := canonicalTypeScriptDirectory(lost, evidenceInputReader{host: memoryInputs{}}); got != lost || settled {
    t.Errorf("%q without an ancestor became %q, settled %t", lost, got, settled)
  }
  linked := linkedInputs{memoryInputs: project.inputs, links: map[string]string{}, kernel: linkKernels[0]}
  linked.chain(project.root, filepath.Join(project.root, "api"), 35)
  behind := filepath.Join(project.root, "hop34")
  parent := filepath.Dir(project.root)
  alias := filepath.Join(filepath.Dir(parent), "alias")
  for _, c := range []struct {
    aliases map[string]string
    want    string
  }{
    {nil, behind},
    {map[string]string{parent: alias}, filepath.Join(alias, filepath.Base(project.root), "hop34")},
  } {
    inputs := evidenceInputReader{host: aliasedInputs{linkedInputs: linked, aliases: c.aliases}}
    if got, settled := canonicalTypeScriptDirectory(behind, inputs); got != filepath.ToSlash(c.want) || settled {
      t.Errorf("with aliases %v, %q became %q, settled %t; want %q", c.aliases, behind, got, settled, c.want)
    }
  }
}
