package evidence

import "testing"

/**
 * Verifies a loader asks each distinct selection of its own base once.
 *
 * Every claim and reference was once asked about every directory and file, so
 * a walk cost paths times populations although most of them share their globs.
 *
 * 1. Declare claims and references of every kind with equal and other globs.
 * 2. Collect the selections of each kind below the project and below a root.
 * 3. Count them, then ask about files and directories.
 *
 * @evidence contracts/testing.md#behavioral-verification configuredGlobs, populationGlobs.matches and populationGlobs.couldMatchDescendant answer over decoded configurations. The number of sets is the number of comparisons one path costs.
 * @evidence contracts/testing.md#independent-expectations Each count is the number of differently written selections in the configuration, and each path is judged by reading its globs.
 * @evidence contracts/testing.md#distinguishing-cases Equal globs under another symbol are one selection. Globs in another order, below another base or of another kind are not. A package reference selects no project file, and a kind that nothing declares opens no directory. An exclusion closes a directory only when it covers all of it.
 * @evidence contracts/testing.md#execution-ownership TestPopulationsAskEachSelectionOnce is a Go unit entry that calls the selection directly, without a filesystem.
 */
func TestPopulationsAskEachSelectionOnce(t *testing.T) {
  root := newMemoryProject("", nil).root
  config := decodeInventoryConfig(t, root, `{"claims":[
    {"type":"typescript","files":["src/**"],"symbol":"type","reference":[
      {"type":"markdown","files":["docs/**/*.md","!docs/old/**"],"symbol":"h2"},
      {"type":"markdown","files":["docs/**/*.md","!docs/old/**"],"symbol":"h3"},
      {"type":"markdown","files":["!docs/old/**","docs/**/*.md"]},
      {"type":"markdown","root":"shared","files":["*.md"]},
      {"type":"typescript","package":"sdk","files":["lib/**"]}
    ]},
    {"type":"typescript","files":["src/**"],"symbol":"function","reference":{"type":"typescript","files":["api/*.ts"]}},
    {"type":"markdown","files":["notes/*.md","!notes/draft*"],"reference":{"type":"markdown","files":["docs/**/*.md","!docs/old/**"]}}
  ]}`)
  project, shared := resolvePopulationBase(root, ""), resolvePopulationBase(root, "shared")
  for _, c := range []struct {
    name                  string
    kind                  artifactKind
    base                  populationBase
    sets                  int
    files, others         []string
    directories, unneeded []string
  }{
    {
      "documents of the project", artifactMarkdown, project, 3,
      []string{"docs/a.md", "docs/deep/a.md", "docs/old/a.md", "notes/a.md"}, []string{"a.md", "docs/a.txt", "notes/deep/a.md", "notes/draft.md"},
      []string{"docs", "docs/deep", "docs/old", "notes"}, []string{"src", "node_modules", "node_modules/pkg/docs", "notes/deep"},
    },
    {
      "documents of a root", artifactMarkdown, shared, 1,
      []string{"a.md"}, []string{"docs/a.md"}, nil, []string{"docs", "notes"},
    },
    {
      "sources of the project", artifactTypeScript, project, 2,
      []string{"src/a.ts", "src/deep/a.ts", "api/a.ts"}, []string{"lib/a.ts", "api/deep/a.ts"},
      []string{"src", "src/deep", "api"}, []string{"lib", "api/deep"},
    },
    {
      "a kind nothing declares", artifactPrisma, project, 0,
      nil, []string{"docs/a.md", "src/a.ts"}, nil, []string{"docs", "src", "node_modules"},
    },
  } {
    globs := configuredGlobs(config, c.kind, c.base)
    if len(globs) != c.sets {
      t.Errorf("%s: %d selections are asked, want %d", c.name, len(globs), c.sets)
    }
    for want, paths := range map[bool][]string{true: c.files, false: c.others} {
      for _, path := range paths {
        if globs.matches(path) != want {
          t.Errorf("%s: matches(%q) = %t", c.name, path, !want)
        }
      }
    }
    for want, directories := range map[bool][]string{true: c.directories, false: c.unneeded} {
      for _, directory := range directories {
        if globs.couldMatchDescendant(directory) != want {
          t.Errorf("%s: couldMatchDescendant(%q) = %t", c.name, directory, !want)
        }
      }
    }
  }

  closed := configuredGlobs(decodeInventoryConfig(t, root, `{"claims":[{"type":"markdown","files":["docs/**/*.md","!docs/old/**"],"reference":{"type":"markdown","files":["docs/*.md"]}}]}`), artifactMarkdown, project)
  if closed.matches("docs/old/a.md") || closed.couldMatchDescendant("docs/old") || !closed.couldMatchDescendant("docs/deep") {
    t.Error("an exclusion that covers a directory left it open or closed another")
  }
  if open, same := configuredGlobs(config, artifactMarkdown, project), (populationGlobs{closed[1], closed[0]}); same.key(project) != closed.key(project) || open.key(project) == closed.key(project) || closed.key(shared) == closed.key(project) {
    t.Error("a walk is replayed for another selection, or repeated for the same one in another order")
  }
}
