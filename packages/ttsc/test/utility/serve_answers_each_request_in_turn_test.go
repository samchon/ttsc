package ttsc_test

import (
  "bytes"
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// serveResponse mirrors the JSON reply RunServe writes per transform request.
type serveResponse struct {
  TypeScript string `json:"typescript"`
  Found      bool   `json:"found"`
}

// serveRequestLine encodes one resident-host transform request line.
func serveRequestLine(t *testing.T, file string) string {
  t.Helper()
  data, err := json.Marshal(map[string]string{"file": file})
  if err != nil {
    t.Fatal(err)
  }
  return string(data)
}

// TestUtilityServeAnswersEachRequestInTurn verifies that a serve host gives each
// request line exactly one reply, in order, from the project as last accepted.
//
// A client matches replies to its requests by their order alone. A line answered
// twice or not at all therefore gives every later file the text of another one.
//
//  1. Ask one host for a file twice, for a file it lacks, for something that is
//     no JSON, and for the first file by a name with a backslash.
//  2. Update it to text that does not compile, ask again, then update another
//     file and the first one. End the input without a last newline.
//  3. Require one reply for each line, with every field it owes.
//
// @evidence contracts/testing.md#behavioral-verification RunServe reads the lines from one stream, keeps its Program and writes the replies that are decoded.
// @evidence contracts/testing.md#independent-expectations The authored sources and edits are the texts, and the order of the lines is the order of the replies.
// @evidence contracts/testing.md#distinguishing-cases A found, a missing and an unreadable request stand side by side. The update after the refused one names another file, so it is accepted only if the refused text is gone.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the host's entry in process over one temporary project. How a host ends with its streams has its own case in the utility package.
func TestUtilityServeAnswersEachRequestInTurn(t *testing.T) {
  t.Parallel()
  const first, other = "export const value: number = 1;", "export const other: number = 1;"
  const editedFirst, editedOther = "export const value: number = 2;", "export const other: number = 2;"
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"module":"commonjs","target":"es2020","noEmit":true},"files":["index.ts","other.ts"]}`)
  writeProjectFile(t, root, "index.ts", first+"\n")
  writeProjectFile(t, root, "other.ts", other+"\n")
  ask := func(name string) string { return serveRequestLine(t, filepath.Join(root, name)) }
  update := func(name, content string) string {
    data, err := json.Marshal(map[string]string{"update": filepath.Join(root, name), "content": content + "\n"})
    if err != nil {
      t.Fatal(err)
    }
    return string(data)
  }
  rows := []struct {
    request string
    // text is what a file request answers; empty for a file not found.
    text string
    // updated is what an update answers; nil for a file request.
    updated *bool
  }{
    {request: ask("index.ts"), text: first},
    {request: ask("index.ts"), text: first},
    {request: ask("missing.ts")},
    {request: "this is not json"},
    // Node resolves to such a name on Windows, and it may be sent elsewhere.
    {request: serveRequestLine(t, strings.TrimRight(root, `/\`)+`\index.ts`), text: first},
    {request: update("index.ts", `export const value: number = "oops";`), updated: new(bool)},
    {request: ask("index.ts"), text: first},
    {request: update("other.ts", editedOther), updated: accepted()},
    {request: ask("other.ts"), text: editedOther},
    {request: update("index.ts", editedFirst), updated: accepted()},
    {request: ask("index.ts"), text: editedFirst},
  }
  requests := make([]string, len(rows))
  for index, row := range rows {
    requests[index] = row.request
  }
  var out bytes.Buffer
  if code := utility.RunServe(strings.NewReader(strings.Join(requests, "\n")), &out, []string{"--cwd", root}); code != 0 {
    t.Fatalf("status %d: %q", code, &out)
  }
  replies := strings.Split(strings.TrimSuffix(out.String(), "\n"), "\n")
  if len(replies) != len(rows) {
    t.Fatalf("%d requests have %d replies: %q", len(rows), len(replies), &out)
  }
  for index, row := range rows {
    var reply struct {
      TypeScript *string `json:"typescript"`
      Found      *bool   `json:"found"`
      Updated    *bool   `json:"updated"`
    }
    if err := json.Unmarshal([]byte(replies[index]), &reply); err != nil {
      t.Fatalf("reply %d: %v: %q", index, err, replies[index])
    }
    if row.updated != nil {
      if reply.Updated == nil || *reply.Updated != *row.updated || reply.Found != nil {
        t.Errorf("%s is answered %s, want updated %v", row.request, replies[index], *row.updated)
      }
      continue
    }
    if reply.Found == nil || *reply.Found != (row.text != "") || reply.TypeScript == nil || strings.TrimSpace(*reply.TypeScript) != row.text || reply.Updated != nil {
      t.Errorf("%s is answered %s, want %q", row.request, replies[index], row.text)
    }
  }
}

// accepted is the answer of an update that was taken.
func accepted() *bool {
  value := true
  return &value
}
