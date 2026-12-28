package evidence

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

/**
 * Verifies the module loader finds a source of the Program under each path the
 * host resolves to it, and settles paths that nothing resolves.
 *
 * A source under edit exists only in the Program. A second path to it that
 * went to the disk would judge an older text.
 *
 * 1. Give the loader two TypeScript sources, one that the host does not place,
 *    and one that is no TypeScript.
 * 2. Ask for the first through two linked folders.
 * 3. Resolve a volume root, a path without an existing ancestor, two files
 *    that resolve to each other, and a folder that is not there.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader answers over a tree in memory, and the case compares the module list, the inventories and the resolved paths.
 * @evidence contracts/testing.md#independent-expectations The host states which file a linked path names. A volume root names itself, and a path without an existing ancestor stays as it was written.
 * @evidence contracts/testing.md#distinguishing-cases The first linked path scans the source, and the second finds that scan. A linked path to no source, a file outside TypeScript, and an endless resolution each end in their own answer.
 * @evidence contracts/testing.md#execution-ownership TestALoaderKnowsOneSourceByEveryPathThatLeadsToIt is a Go unit entry that reads no disk.
 */
func TestALoaderKnowsOneSourceByEveryPathThatLeadsToIt(t *testing.T) {
  project := newMemoryProject("", map[string]string{
    "src/shape.ts": "export interface Shape {}\n",
    "src/late.ts":  "export interface Late {}\n",
  })
  script := parseTestSourceFile(t, "src/script.js", "export const script = 1;\n")
  loader := newTypeScriptLoaderWithSources(project.root, nil, append(project.sources, script), project.inputReader())
  loader.physical = func(name string) (string, bool) {
    name = strings.Replace(name, "/first/", "/src/", 1)
    name = strings.Replace(name, "/second/", "/src/", 1)
    return filepath.FromSlash(name), strings.HasSuffix(name, "/src/shape.ts")
  }
  if modules := loader.programModules(); !slices.Equal(modules, []string{"src/late.ts", "src/shape.ts"}) {
    t.Fatalf("modules of the Program: %q", modules)
  }
  first := loader.inventory("first/shape.ts")
  if first == nil || len(first.Units) != 1 || first.Units[0].Target != "Shape" {
    t.Fatalf("a linked path found %#v", first)
  }
  if second := loader.inventory("second/shape.ts"); second != first {
    t.Fatalf("another linked path found %#v", second)
  }
  if absent := loader.inventory("first/late.ts"); absent != nil {
    t.Fatalf("a path that the host does not resolve found %#v", absent)
  }

  volume := filepath.VolumeName(project.root) + string(filepath.Separator)
  if resolved, settled := loader.physicalPath(volume); resolved != volume || !settled {
    t.Errorf("%q resolved to %q, %v", volume, resolved, settled)
  }
  lost := filepath.Join(volume, "lost", "shape.ts")
  if expanded := expandTypeScriptPath(lost, evidenceInputReader{host: memoryInputs{}}); expanded != lost {
    t.Errorf("%q expanded to %q", lost, expanded)
  }
  left, right := filepath.Join(project.root, "left"), filepath.Join(project.root, "right")
  circle := evidenceInputReader{host: circlingInputs{linkedInputs: linkedInputs{memoryInputs: project.inputs}, left: left, right: right}}
  if _, settled := physicalTypeScriptPath(left, circle); settled {
    t.Error("two paths that resolve to each other settled")
  }
  if files, problem := loader.walk("absent"); len(files) != 0 || problem == "" {
    t.Errorf("an absent folder lists %q with problem %q", files, problem)
  }

  dependencies := graphDependencies{populations: []typeScriptPopulation{{
    globs:    populationGlobs{},
    resolved: filepath.ToSlash(project.root),
  }}}
  if dependencies.selects(rule.ProjectSource{FileName: string(script.FileName()), PhysicalName: string(script.FileName())}) {
    t.Error("a population of TypeScript files selects a script")
  }
}
