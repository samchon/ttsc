package evidence

import (
  "encoding/json"
  "io/fs"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// refusingReader answers natively, except that one directory may not be listed.
type refusingReader struct {
  rule.ProjectInputReader
  directory string
}

func (reader refusingReader) ReadDir(name string) ([]os.DirEntry, error) {
  asked, err := os.Stat(name)
  if err != nil {
    return nil, err
  }
  refused, err := os.Stat(reader.directory)
  if err != nil {
    return nil, err
  }
  if os.SameFile(asked, refused) {
    return nil, fs.ErrPermission
  }
  return reader.ProjectInputReader.ReadDir(name)
}

func (reader refusingReader) WalkDir(name string, visit fs.WalkDirFunc) error {
  return rule.WalkProjectInputs(reader, name, visit)
}

/**
 * Verifies a directory that cannot be listed is reported once, at its cause,
 * and in the spelling a reader can open.
 *
 * A population that could not be read must not reach evaluation healthy and
 * empty. A reference then blames its globs, and a claim deactivates without a
 * word, so the build goes green over code nobody answers for. The refusal comes
 * from the reader the host supplies, so no permission of the machine decides
 * whether the case runs.
 *
 *  1. Refuse the root of a claim, of a reference under two glob shapes, and of a TypeScript reference.
 *  2. Refuse a directory below a root inside the project and below one above it.
 *  3. Ask the Prisma collector about the same places.
 *  4. List every place again without a refusal and require no such message.
 *
 * @evidence contracts/testing.md#behavioral-verification The graph rule and the Prisma address collector run over a reader that refuses one directory. Each names that directory in exactly one message, reports neither an empty glob nor the machine's absolute path as its own spelling, and records exactly one failed Prisma base without addresses.
 * @evidence contracts/testing.md#independent-expectations Every expected spelling is an authored literal relative to the project: the declared root, or the path through it. The refusal is a permission error the case makes.
 * @evidence contracts/testing.md#distinguishing-cases A refused root and a refused entry differ, as do a root in the project and one above it, a glob that opens with a wildcard and one that opens with a name, and a claim and a reference. A refused directory that no Prisma glob reaches is neither listed nor reported. The same trees without a refusal report no failure.
 * @evidence contracts/testing.md#execution-ownership The rule runs in the Go test process over a temporary tree. Nothing is started, and no permission changes.
 */
func TestAnUnlistableDirectoryIsReportedAtItsCause(t *testing.T) {
  const claimed = `{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"type","reference":REFERENCE}]}`
  files := map[string]string{
    "documents/requirements/pricing.md":        "## Discounts {#discounts}\n",
    "documents/requirements/private/hidden.md": "## Hidden {#hidden}\n",
    "api/public.ts":                            "export interface IPublic {}\n",
    "schema/models/private/hidden.prisma":      "model Hidden {}\n",
    "project/docs/public.md":                   "## Public {#public}\n",
    "project/docs/private/hidden.md":           "## Hidden {#hidden}\n",
    "project/prisma/private/hidden.prisma":     "model Hidden {}\n",
    "project/src/sale.ts":                      "export interface ISale {}\n",
  }
  for _, scenario := range []struct{ refused, config, want string }{
    {
      "documents",
      `{"claims":[{"type":"markdown","root":"../documents","files":["requirements/**/*.md"],"symbol":"h2","reference":{"type":"markdown","files":["docs/**/*.md"],"symbol":"h3"}}]}`,
      "could not walk Markdown root '../documents': permission denied",
    },
    {
      "documents",
      strings.Replace(claimed, "REFERENCE", `{"type":"markdown","root":"../documents","files":["requirements/**/*.md"],"symbol":"h2"}`, 1),
      "could not walk Markdown root '../documents': permission denied",
    },
    {
      "documents",
      strings.Replace(claimed, "REFERENCE", `{"type":"markdown","root":"../documents","files":["**/*.md"],"symbol":"h2"}`, 1),
      "could not walk Markdown root '../documents': permission denied",
    },
    {
      "documents/requirements/private",
      strings.Replace(claimed, "REFERENCE", `{"type":"markdown","root":"../documents","files":["requirements/**/*.md"],"symbol":"h2"}`, 1),
      "could not inspect '../documents/requirements/private': permission denied",
    },
    {
      "project/docs/private",
      strings.Replace(claimed, "REFERENCE", `{"type":"markdown","files":["docs/**/*.md"],"symbol":"h2"}`, 1),
      "could not inspect 'docs/private': permission denied",
    },
    {
      "api",
      strings.Replace(claimed, "REFERENCE", `{"type":"typescript","root":"../api","files":["**/*.ts"],"symbol":"type"}`, 1),
      "could not list TypeScript root '../api': permission denied",
    },
  } {
    workspace := t.TempDir()
    refused := filepath.Join(workspace, filepath.FromSlash(scenario.refused))
    for _, denied := range []bool{true, false} {
      var reader rule.ProjectInputReader = rule.NewProjectInputTrace(nil)
      expected := 0
      if denied {
        reader = refusingReader{ProjectInputReader: reader, directory: refused}
        expected = 1
      }
      messages := runRootedGraphThrough(t, workspace, files, scenario.config, reader, graphRule{})
      if named := countProblemsContaining(messages, scenario.want); named != expected {
        t.Errorf("refused=%v %s: %d messages say %q, want %d:\n%s", denied, scenario.refused, named, scenario.want, expected, strings.Join(messages, "\n"))
      }
      failures := countProblemsContaining(messages, "could not walk") + countProblemsContaining(messages, "could not inspect") + countProblemsContaining(messages, "could not list")
      for _, derived := range []string{"matched no", "'" + filepath.ToSlash(refused) + "'"} {
        failures += countProblemsContaining(messages, derived)
      }
      if failures != expected {
        t.Errorf("refused=%v %s: %d failure messages, want %d:\n%s", denied, scenario.refused, failures, expected, strings.Join(messages, "\n"))
      }
    }
  }

  workspace := t.TempDir()
  root := filepath.Join(workspace, "project")
  runRootedGraphIn(t, workspace, files, `{"claims":[]}`)
  for _, scenario := range []struct{ refused, reference, want string }{
    {"schema", `{"type":"prisma","root":"../schema","files":["models/**/*.prisma"],"symbol":"model"}`, "could not walk Prisma root '../schema': permission denied"},
    {"schema/models/private", `{"type":"prisma","root":"../schema","files":["models/**/*.prisma"],"symbol":"model"}`, "could not inspect '../schema/models/private': permission denied"},
    {"project/prisma/private", `{"type":"prisma","files":["prisma/**/*.prisma"],"symbol":"model"}`, "could not inspect 'prisma/private': permission denied"},
  } {
    for _, denied := range []bool{true, false} {
      config, problems := decodeGraphConfig(json.RawMessage(strings.Replace(claimed, "REFERENCE", scenario.reference, 1)))
      if len(problems) != 0 {
        t.Fatal(problems)
      }
      var reader rule.ProjectInputReader = rule.NewProjectInputTrace(nil)
      expected := 0
      if denied {
        reader = refusingReader{ProjectInputReader: reader, directory: filepath.Join(workspace, filepath.FromSlash(scenario.refused))}
        expected = 1
      }
      config.inputs = evidenceInputReader{host: reader}
      resolveGraphBases(root, &config)
      addresses, failed, reported := configuredPrismaAddressesWithHealth(config)
      if len(reported) != expected || countProblemsContaining(reported, scenario.want) != expected || len(failed) != expected || len(addresses) != 1-expected {
        t.Errorf("refused=%v %s: %d addresses, %d failed bases, problems %+v, want %q", denied, scenario.refused, len(addresses), len(failed), reported, scenario.want)
      }
    }
  }

  // No glob reaches the documents beside the schema, so nobody lists them.
  inputs := newRefusingInputs("project/docs")
  config, problems := decodeGraphConfig(json.RawMessage(strings.Replace(claimed, "REFERENCE", `{"type":"prisma","files":["prisma/**/*.prisma"],"symbol":"model"}`, 1)))
  if len(problems) != 0 {
    t.Fatal(problems)
  }
  config.inputs = evidenceInputReader{host: rule.NewProjectInputTrace(inputs)}
  resolveGraphBases(root, &config)
  addresses, failed, reported := configuredPrismaAddressesWithHealth(config)
  if len(addresses) != 1 || len(failed) != 0 || len(reported) != 0 {
    t.Errorf("an unrelated refusal: %d addresses, %d failed bases, problems %+v", len(addresses), len(failed), reported)
  }
  listed := map[string]bool{}
  for directory := range inputs.listings {
    listed[filepath.Base(directory)] = true
  }
  if listed["docs"] || !listed["private"] {
    t.Errorf("the Prisma walk listed %v", listed)
  }
}
