package evidence

import (
  "encoding/json"
  "maps"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestALinkChainEndsWhereTheRuleOrTheKernelStops verifies that a population
// behind too many links is refused by name and never read as an empty one.
//
// The rule follows 32 links. A kernel follows its own number, so a longer chain
// fails in the kernel on macOS and in the rule elsewhere. An empty population
// would deactivate its claim without a word.
//
//  1. Put a chain of links in front of a root, of its parent or of the project.
//  2. Run the graph under the link limits of each platform.
//  3. Compare the refusal, or the obligation of a population that was reached.
//
// @evidence contracts/testing.md#behavioral-verification graphRule.Check runs over a tree in memory with directory links, and configuredPrismaAddresses over the same tree for the Prisma root.
// @evidence contracts/testing.md#independent-expectations The limits are those the platforms document. Every sentence is a literal, and the length of the chain decides which side refuses it.
// @evidence contracts/testing.md#distinguishing-cases 32 links resolve everywhere and 34 do not. A chain above the root differs from one at the root. The project root as a Markdown base is refused without naming a property, and as a TypeScript base it still owes its obligation.
// @evidence contracts/testing.md#execution-ownership In-process rule calls over memory. TestTheResolverFollowsExactlyItsBoundOfLinks asks the real filesystem.
func TestALinkChainEndsWhereTheRuleOrTheKernelStops(t *testing.T) {
  const reach = `"symbol":"type","reference":{"type":"markdown","files":["docs/**/*.md"],"symbol":"h2"}}]}`
  files := map[string]string{
    "project/docs/pricing.md":        "## Discounts {#discounts}\n",
    "project/src/sale.ts":            "export interface ISale {}\n",
    "project/src/spec.ts":            "export interface ISpec {}\n",
    "shared/requirements/pricing.md": "## Discounts {#discounts}\n",
    "shared/models/user.prisma":      "model User {\n  id Int @id\n}\n",
  }
  for _, kernel := range linkKernels {
    for _, c := range []struct {
      name    string
      links   int
      target  string
      project string
      config  string
      // refused is the root a message names, and owed what a reached
      // population reports.
      refused, owed string
      absent        string
    }{
      {
        name: "a Markdown root", links: 35, target: "shared", project: "project",
        config: `{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"type",
          "reference":{"type":"markdown","root":"../hop34","files":["requirements/**/*.md"],"symbol":"h2"}}]}`,
        refused: "markdown root '../hop34'", absent: "matched no markdown files",
      },
      {
        name: "a TypeScript root", links: 35, target: "project", project: "project",
        config:  `{"claims":[{"type":"typescript","root":"../hop34","files":["src/**/*.ts"],` + reach,
        refused: "typescript root '../hop34'",
      },
      {
        name: "a directory above a TypeScript root", links: 34, target: "", project: "project",
        config:  `{"claims":[{"type":"typescript","root":"../hop33/project","files":["src/**/*.ts"],` + reach,
        refused: "typescript root '../hop33/project'",
      },
      {
        name: "the last link that is followed", links: 32, target: "project", project: "project",
        config: `{"claims":[{"type":"typescript","root":"../hop31","files":["src/**/*.ts"],` + reach,
        owed:   "Missing acknowledgement for 'docs/pricing.md#discounts'",
      },
      {
        name: "the project of a Markdown population", links: 34, target: "project", project: "hop33",
        config:  `{"claims":[{"type":"typescript","files":["src/**/*.ts"],` + reach,
        refused: "ttsc project root", absent: "Correct the 'root' property",
      },
      {
        name: "the project of a TypeScript population", links: 34, target: "project", project: "hop33",
        config: `{"claims":[{"type":"typescript","files":["src/sale.ts"],"symbol":"type",
          "reference":{"type":"typescript","files":["src/spec.ts"],"symbol":"type"}}]}`,
        owed: "Missing acknowledgement for 'ISpec'",
      },
    } {
      t.Run(kernel.name+"/"+c.name, func(t *testing.T) {
        tree := newMemoryProject("", files)
        inputs := linkedInputs{memoryInputs: tree.inputs, links: map[string]string{}, kernel: kernel}
        inputs.chain(tree.root, filepath.Join(tree.root, c.target), c.links)
        root := filepath.Join(tree.root, c.project)
        sources := []*shimast.SourceFile{}
        for _, relative := range slices.Sorted(maps.Keys(files)) {
          if inner, inside := strings.CutPrefix(relative, "project/"); inside && isTypeScriptTestPath(relative) {
            sources = append(sources, shimparser.ParseSourceFile(
              shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute(filepath.Join(root, inner))},
              files[relative],
              shimcore.ScriptKindTS,
            ))
          }
        }
        reporter := &capturedProjectReporter{}
        context := rule.NewProjectContext(
          rule.ProjectIdentity{PhysicalProjectRoot: root}, sources, nil,
          rule.SeverityError, json.RawMessage(c.config), reporter,
        )
        context.Inputs = inputs
        graphRule{}.Check(context)

        messages := reporter.messages
        if c.project != "project" && c.links > kernel.follows {
          want := "Evidence graph project root '" + root + "' is not a readable directory. Fix the ttsc project identity before evaluating evidence globs."
          if len(messages) != 1 || messages[0] != want {
            t.Fatalf("messages = %q, want only %q", messages, want)
          }
          return
        }
        if c.refused != "" {
          assertLinkRefusal(t, messages, c.refused, c.links > kernel.follows)
        } else if countProblemsContaining(messages, "found no directory at the end of") != 0 {
          t.Fatalf("a population the host reaches was refused: %q", messages)
        }
        if c.refused == "ttsc project root" {
          assertProblemContains(t, messages, "Run ttsc against the directory those links end at.")
        }
        assertProblemContains(t, messages, c.owed)
        if c.absent != "" && countProblemsContaining(messages, c.absent) != 0 {
          t.Fatalf("%q was reported: %q", c.absent, messages)
        }
      })
    }

    t.Run(kernel.name+"/a Prisma root", func(t *testing.T) {
      tree := newMemoryProject("project", files)
      workspace := filepath.Dir(tree.root)
      inputs := linkedInputs{memoryInputs: tree.inputs, links: map[string]string{}, kernel: kernel}
      inputs.chain(workspace, filepath.Join(workspace, "shared"), 35)
      config := decodeInventoryConfig(t, tree.root, `{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"type",
        "reference":{"type":"prisma","root":"../hop34","files":["models/**/*.prisma"],"symbol":"model"}}]}`)
      config.inputs = evidenceInputReader{host: inputs}
      resolveGraphBases(tree.root, &config)
      addresses, failed, problems := configuredPrismaAddresses(config, newPrismaCapture(config.inputs))
      assertLinkRefusal(t, problems, "prisma root '../hop34'", 35 > kernel.follows)
      if len(addresses) != 0 || len(failed) != 1 {
        t.Fatalf("a refused root selected %d schemas and failed %d populations", len(addresses), len(failed))
      }
    })
  }
}

// assertLinkRefusal requires the sentence of the side that refused root: the
// kernel's own reason, or the rule's limit.
func assertLinkRefusal[T string | graphDiagnostic](t *testing.T, messages []T, root string, byKernel bool) {
  t.Helper()
  const limit = "passes through a chain of links longer than this rule follows"
  if !byKernel {
    assertProblemContains(t, messages, "found no directory at the end of the "+root)
    assertProblemContains(t, messages, limit)
    return
  }
  assertProblemContains(t, messages, "could not examine the "+root)
  assertProblemContains(t, messages, errTooManyLinks.Error())
  if countProblemsContaining(messages, limit) != 0 {
    t.Fatalf("the kernel refused the root and the rule named its own limit: %v", messages)
  }
}
