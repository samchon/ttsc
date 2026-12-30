package evidence

import (
  "encoding/json"
  "path/filepath"
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestSwaggerDeclaresTheFilesADocumentRefersTo verifies an edit of a file that
// holds a path item can raise a cycle.
//
// Options name the document alone. A referred file that is not declared raises
// no event, and the citation of its operation keeps reporting green.
//
//  1. Read the references of single lines in JSON and in YAML.
//  2. Publish the inputs of a document whose files refer to each other.
//  3. Publish them for a host that names no project root.
//
// @evidence contracts/testing.md#behavioral-verification swaggerReferredFiles answers for one text, and graphRule.ProjectInputs for a temporary tree with a chain, a cycle and a missing file.
// @evidence contracts/testing.md#independent-expectations Each row names the file its reference means under RFC 3986, and the tree lists every file that some reference names.
// @evidence contracts/testing.md#distinguishing-cases Quoted, escaped, plain, commented and flow values are separate. A fragment of the same document, a URL and a value that is no reference name no file. A missing file is declared, because its appearance is what matters. A document that only a disabled reference names declares nothing. Without a project root no document is read.
// @evidence contracts/testing.md#execution-ownership In-process functions over text and t.TempDir.
func TestSwaggerDeclaresTheFilesADocumentRefersTo(t *testing.T) {
  directory := newMemoryProject("api", nil).root
  for text, want := range map[string]string{
    `{"$ref": "./orders.json"}`:                    "orders.json",
    `{"$ref":"paths\/orders.json#\/get"}`:          "paths/orders.json",
    `$ref: 'it''s.yaml'`:                           "it's.yaml",
    "$ref: ../orders.yaml#/paths/~1orders\r\n":     "../orders.yaml",
    "'$ref':   orders.yaml # the orders\n":         "orders.yaml",
    "/a: { $ref: orders.yaml, summary: Lists. }":   "orders.yaml",
    "/a: {$ref: orders/{id}.yaml}":                 "orders/{id}.yaml",
    "$ref: orders/{id}.yaml":                       "orders/{id}.yaml",
    "$ref:\n  orders.yaml":                         "orders.yaml",
    "$ref: my%20orders/%7Bid%7D.yaml?v=1#/a":       "my orders/{id}.yaml",
    `$ref: .\orders.yaml`:                          "orders.yaml",
    `{"$ref": "#/components/pathItems/Orders"}`:    "",
    "$ref: https://example.com/orders.yaml":        "",
    "$ref: //example.com/orders.yaml":              "",
    "$ref: 100%.yaml":                              "",
    `{"$ref": "\q.yaml"}`:                          "",
    "$ref: [orders.yaml]":                          "",
    "reference: orders.yaml\nsummary: See $ref.\n": "",
  } {
    expected := []string{}
    if want != "" {
      expected = append(expected, filepath.Join(directory, filepath.FromSlash(want)))
    }
    if got := swaggerReferredFiles(directory, text); !reflect.DeepEqual(got, expected) {
      t.Errorf("%q refers to %q, want %q", text, got, expected)
    }
  }

  // An absolute reference keeps the volume of the document.
  absolute := filepath.VolumeName(directory) + filepath.FromSlash("/shared/orders.yaml")
  for _, reference := range []string{"/shared/orders.yaml", "file:///" + filepath.VolumeName(absolute) + "/shared/orders.yaml"} {
    if got := swaggerReferredFiles(directory, "$ref: "+reference); len(got) != 1 || got[0] != filepath.Clean(absolute) {
      t.Errorf("%q refers to %q, want %q", reference, got, absolute)
    }
  }

  root := t.TempDir()
  writeMarkdownCaptureFiles(t, root, map[string]string{
    "api/main.yaml":          "/orders: { $ref: paths/orders.yaml }\n/late: { $ref: paths/late.yaml }\n",
    "api/paths/orders.yaml":  "get: { $ref: ../schemas/order.yaml }\npost: { $ref: ../schemas/order.yaml }\n",
    "api/schemas/order.yaml": "$ref: ../main.yaml#/components\n",
    "api/unused.yaml":        "/old: { $ref: paths/old.yaml }\n",
  })
  inputs := graphRule{}.ProjectInputs(rule.NewProjectInputContext(
    rule.ProjectIdentity{PhysicalProjectRoot: root}, rule.SeverityError,
    json.RawMessage(`{"claims":[{"type":"typescript","files":["src/**"],"reference":[
      {"type":"swagger","file":"api/main.yaml"},
      {"type":"swagger","file":"https://example.com/openapi.json"},
      {"type":"swagger","file":"api/unused.yaml","severity":"off"}
    ]}]}`),
  ))
  if len(inputs) != 4 {
    t.Errorf("each file is declared once: %v", inputs)
  }
  assertDeclares(t, inputs, rule.ProjectInputFile, []string{
    "api/main.yaml",
    filepath.Join(root, "api", "paths", "orders.yaml"),
    filepath.Join(root, "api", "paths", "late.yaml"),
    filepath.Join(root, "api", "schemas", "order.yaml"),
  })

  options, err := json.Marshal(map[string]any{"claims": []any{map[string]any{
    "type":  "typescript",
    "files": []string{"src/**"},
    "reference": map[string]any{
      "type": "swagger",
      "file": filepath.ToSlash(filepath.Join(root, "api", "main.yaml")),
    },
  }}})
  if err != nil {
    t.Fatal(err)
  }
  inputs = graphRule{}.ProjectInputs(rule.NewProjectInputContext(
    rule.ProjectIdentity{}, rule.SeverityError, options,
  ))
  if len(inputs) != 1 {
    t.Errorf("without a project root the options alone name files: %v", inputs)
  }
}
