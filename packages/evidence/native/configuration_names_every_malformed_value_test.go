package evidence

import (
  "encoding/json"
  "strings"
  "testing"
)

/**
 * Verifies every malformed value of the configuration is refused once, at its
 * own property.
 *
 * An unchecked JavaScript configuration reaches the decoder in any shape. A
 * value that decodes to its zero value would silently widen or empty a
 * population, and two reports of one value send the author to a second place.
 *
 * 1. Replace one value of a valid configuration at a time.
 * 2. Require exactly one problem, with the property and the repair.
 * 3. Make two faults in one configuration and require both to be named.
 * 4. Decode the valid neighbors of the package names without a problem.
 *
 * @evidence contracts/testing.md#behavioral-verification decodeGraphConfig returns one problem per row of the first table, which opens with the property path and holds the repair, and exactly the two named problems per row of the second.
 * @evidence contracts/testing.md#independent-expectations A row of the first table differs from a valid configuration in one value, so one problem is owed and its path is where the value stands. A row of the second holds two faults.
 * @evidence contracts/testing.md#distinguishing-cases A missing value, another JSON type, null, an empty value and an unsupported word are different states of one property. A claim and a reference name different supported kinds. Package names stand on both sides of each rule. The superseded names `sources` and `citedBy` also leave out the property that replaced them.
 * @evidence contracts/testing.md#execution-ownership TestConfigurationNamesEveryMalformedValue is a Go unit entry that decodes literal JSON without a filesystem.
 */
func TestConfigurationNamesEveryMalformedValue(t *testing.T) {
  claim := func(kind, extra, reference string) string {
    return `{"claims":[{"type":"` + kind + `","files":["src/**"],` + extra + `"reference":` + reference + `}]}`
  }
  reference := func(value string) string { return claim("typescript", "", value) }
  packaged := func(name string) string {
    return reference(`{"type":"typescript","files":["lib/**"],"package":` + name + `}`)
  }
  const valid = `{"type":"markdown","files":["docs/**"]}`
  for _, c := range []struct{ raw, path, want string }{
    {``, "", "the rule requires an ITtscEvidenceGraphConfig options object"},
    {`[]`, "configuration", "expected an object"},
    {`{}`, "claims", "the required claim array is missing"},
    {`{"claims":{}}`, "claims", "expected an array of Markdown or TypeScript claims"},
    {`{"claims":[]}`, "claims", "at least one claim is required"},
    {`{"claims":[1]}`, "claims[0]", "expected an object"},
    {`{"claims":[null]}`, "claims[0]", "expected an object"},
    {`{"claims":[{"type":"typescript","reference":` + valid + `}]}`, "claims[0].files", "the required project-relative glob array is missing"},
    {`{"claims":[{"type":"typescript","files":[],"reference":` + valid + `}]}`, "claims[0].files", "at least one positive glob is required"},
    {`{"claims":[{"type":"typescript","files":["!src/private/**"],"reference":` + valid + `}]}`, "claims[0].files", "files array must contain at least one positive glob"},
    {`{"claims":[{"type":"typescript","files":["/src/index.ts"],"reference":` + valid + `}]}`, "claims[0].files", "every files pattern must be project-relative"},
    {`{"claims":[{"type":"typescript","files":["src/**"]}]}`, "claims[0].reference", "the required evidence reference is missing"},
    {claim("typescript", `"documents":["legacy"],`, valid), "claims[0].documents", "unknown property"},
    {claim("typescript", `"symbol":[],`, valid), "claims[0].symbol", "an empty symbol array selects no evidence units"},
    {`{"claims":[{"type":"typescript","files":["src/**"],"reference":` + valid + `}],"severity":"error"}`, "configuration.severity", "severity belongs only in the outer @ttsc/lint rule setting"},
    {claim("graphql", "", valid), "claims[0].type", "unsupported artifact type 'graphql'; expected 'markdown', 'prisma', or 'typescript'"},
    {claim("typescript", `"name":1,`, valid), "claims[0].name", "expected a diagnostic-only string label"},
    {claim("typescript", `"disabled":null,`, valid), "claims[0].disabled", "expected a boolean"},
    {claim("typescript", `"severity":"fatal",`, valid), "claims[0].severity", "expected 'off'"},
    {claim("typescript", `"severity":3,`, valid), "claims[0].severity", "expected 'off'"},
    {claim("typescript", `"severity":null,`, valid), "claims[0].severity", "expected 'off'"},
    {claim("typescript", `"root":["."],`, valid), "claims[0].root", "expected one directory path"},
    {claim("typescript", `"symbol":"h1",`, valid), "claims[0].symbol", "symbol 'h1' is not supported for typescript"},
    {claim("prisma", "", `{"type":"typescript","files":["src/**"]}`), "claims[0].reference.type", "requires a Markdown or TypeScript claim"},
    {reference(`1`), "claims[0].reference", "expected one reference object or an array"},
    {reference(`null`), "claims[0].reference", "expected one reference object or an array"},
    {reference(`[]`), "claims[0].reference", "an empty reference array"},
    {reference(`[1]`), "claims[0].reference[0]", "expected an object"},
    {reference(`[` + valid + `,{"type":"markdown"}]`), "claims[0].reference[1].files", "glob array is missing"},
    {reference(`{"files":["docs/**"]}`), "claims[0].reference.type", "the artifact discriminator is required"},
    {reference(`{"type":1,"files":["docs/**"]}`), "claims[0].reference.type", "expected a supported artifact type string"},
    {reference(`{"type":"graphql","files":["docs/**"]}`), "claims[0].reference.type", "expected 'markdown', 'prisma', 'swagger', or 'typescript'"},
    {reference(`{"type":"markdown","files":"docs/**"}`), "claims[0].reference.files", "expected an array of project-relative glob strings"},
    {reference(`{"type":"markdown","files":["docs/**"],"root":1}`), "claims[0].reference.root", "expected one directory path"},
    {reference(`{"type":"markdown","files":["docs/**"],"root":"docs/*"}`), "claims[0].reference.root", "is a glob"},
    {reference(`{"type":"graphql","files":["docs/**"],"root":"api"}`), "claims[0].reference.type", "expected 'markdown', 'prisma', 'swagger', or 'typescript'"},
    {reference(`{"type":"markdown","files":["docs/**"],"file":"a.md"}`), "claims[0].reference.file", "Markdown and TypeScript references use 'files' globs"},
    {reference(`{"type":"markdown","files":["docs/**"],"package":"sdk"}`), "claims[0].reference.package", "only a TypeScript reference can select an installed package"},
    {reference(`{"type":"markdown","files":["docs/**"],"symbol":1}`), "claims[0].reference.symbol", "expected a supported symbol string or array"},
    {reference(`{"type":"markdown","files":["docs/**"],"symbol":[1]}`), "claims[0].reference.symbol", "expected a supported symbol string or array"},
    {reference(`{"type":"markdown","files":["docs/**"],"symbol":["h4","h5"]}`), "claims[0].reference.symbol", "symbol 'h5' is not supported for markdown"},
    {reference(`{"type":"markdown","files":["docs/**"],"severity":"fatal"}`), "claims[0].reference.severity", "expected 'off'"},
    {reference(`{"type":"swagger"}`), "claims[0].reference.file", "the required Swagger file path or URL is missing"},
    {reference(`{"type":"swagger","file":1}`), "claims[0].reference.file", "expected one exact file path"},
    {reference(`{"type":"swagger","file":""}`), "claims[0].reference.file", "must not be empty"},
    {reference(`{"type":"swagger","file":"a.json","root":"api"}`), "claims[0].reference.root", "a Swagger reference owns one exact document"},
    {reference(`{"type":"typescript"}`), "claims[0].reference", "a local TypeScript reference needs 'files' globs. There is no implicit project population"},
    {reference(`{"type":"typescript","files":["src/**"],"file":"a.ts"}`), "claims[0].reference.file", "a TypeScript reference selects its population with 'files' globs"},
    {packaged(`1`), "claims[0].reference.package", "expected an installed package name"},
    {packaged(`""`), "claims[0].reference.package", "must not be empty"},
    {packaged(`" sdk"`), "claims[0].reference.package", "leading or trailing whitespace"},
    {packaged(`"./sdk"`), "claims[0].reference.package", "is a path rather than a package name; use 'files' for a local population"},
    {packaged(`"/sdk"`), "claims[0].reference.package", "is a path rather than a package name"},
    {packaged(`"..\\sdk"`), "claims[0].reference.package", "is a path rather than a package name"},
    {packaged(`"sdk/lib"`), "claims[0].reference.package", "names a path inside a package"},
    {packaged(`"@scope/sdk/lib"`), "claims[0].reference.package", "names a path inside a package; select the package and narrow it with 'files'"},
    {packaged(`"@scope"`), "claims[0].reference.package", "is an incomplete scoped package name"},
  } {
    opening := "Invalid evidence/graph configuration"
    if c.path != "" {
      opening += " at " + c.path
    }
    _, problems := decodeGraphConfig(json.RawMessage(c.raw))
    if len(problems) != 1 || !strings.HasPrefix(problems[0], opening+": ") || !strings.Contains(problems[0], c.want) {
      t.Errorf("%s\nwant one problem at %s with %q, got %q", c.raw, c.path, c.want, problems)
    }
  }
  for _, c := range []struct{ raw, first, second string }{
    {
      `{"sources":[{"type":"markdown","files":["docs/**"],"citedBy":{"type":"typescript","files":["src/**"]}}]}`,
      "at configuration.sources: the graph is now declared from the claiming side; declare 'claims'",
      "at claims: the required claim array is missing",
    },
    {
      `{"claims":[{"type":"typescript","files":["src/**"],"citedBy":` + valid + `}]}`,
      "at claims[0].citedBy: this relation was inverted; declare the evidence this claim cites under 'reference'",
      "at claims[0].reference: the required evidence reference is missing",
    },
    {
      claim("typescript", `"severity":"fatal",`, `[]`),
      "at claims[0].severity: expected 'off'",
      "at claims[0].reference: an empty reference array",
    },
    {
      reference(`{"type":"typescript","file":"src/index.ts"}`),
      "at claims[0].reference.file: singular 'file' is only supported by Swagger references",
      "at claims[0].reference: a local TypeScript reference needs 'files' globs",
    },
    {
      reference(`{"type":"typescript","package":"./lib"}`),
      "at claims[0].reference.package: './lib' is a path rather than a package name; use 'files' for a local population",
      "at claims[0].reference: a local TypeScript reference needs 'files' globs",
    },
    {
      reference(`{"type":"typescript","package":"@org/api/lib"}`),
      "at claims[0].reference.package: '@org/api/lib' names a path inside a package; select the package and narrow it with 'files'",
      "at claims[0].reference: a local TypeScript reference needs 'files' globs",
    },
  } {
    _, problems := decodeGraphConfig(json.RawMessage(c.raw))
    if len(problems) != 2 || !strings.Contains(problems[0], c.first) || !strings.Contains(problems[1], c.second) {
      t.Errorf("%s\nwant %q and %q, got %q", c.raw, c.first, c.second, problems)
    }
  }
  for name, want := range map[string]string{`"sdk"`: "sdk", `"@scope/sdk"`: "@scope/sdk", `"@scope\\sdk"`: "@scope/sdk"} {
    config, problems := decodeGraphConfig(json.RawMessage(packaged(name)))
    if len(problems) != 0 || config.Claims[0].References[0].Package != want {
      t.Errorf("package %s was refused or renamed: %q, %+v", name, problems, config)
    }
  }
}
