//go:build ttsc_typescript_7_1

package utility

import (
  "bytes"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestResidentHostsStopTheContentMappersOfAKeptProgram verifies a resident
// host that keeps a generation's Program to lend its parsed files stops that
// Program's content mappers once the generation is answered.
//
// A one-shot `transform` closes its Program before it exits, so each mapper
// project it opened is closed and its mapper processes stop. The resident
// transform-serve and serve hosts kept the whole Program for the next load,
// mappers included, although lending never takes a mapped file and every load
// opens its own mapper project: the mappers of the last generation stayed open
// until the host ended, up to five idle minutes after its consumer had reset.
//
//  1. Answer two transform-serve generations of a project whose query.sql only
//     its content mapper turns into TypeScript, the second after an edit.
//  2. After each answer require every mapper project opened so far to be
//     closed, and the generation's Program to stay kept for lending.
//  3. Build and rebuild the same project in a serve host and require the same.
//
// @evidence contracts/testing.md#behavioral-verification The real transform-serve request handler and serve rebuild load the project through a real Node mapper speaking the compiler's protocol; the mapper's own request log is read after each answer, and the kept Program is read from the host state.
// @evidence contracts/testing.md#independent-expectations A one-shot run closes every project it opens before it exits, so the oracle is that the mapper has received one closeProject per openProject when an answer is out; a successful status needs the mapper, because index.ts reads a column only the mapped text declares.
// @evidence contracts/testing.md#distinguishing-cases The first generation separates a kept Program whose mappers stopped from one that kept them; the edited second generation separates a host whose next load reopened mappers from one that reused stopped ones, and the kept Program separates releasing mappers from dropping the lender.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project built only on the TypeScript 7.1 target, which alone has content mappers; it starts its own Node mapper through the compiler and closes both host states.
func TestResidentHostsStopTheContentMappersOfAKeptProgram(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) {
    t.Helper()
    writeCheckServeFile(t, filepath.Join(root, name), text)
  }
  write("tsconfig.json", `{
  "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "target": "es2020", "strict": true },
  "files": ["index.ts"],
  "contentMappers": [{ "package": "sql-mapper", "extensions": [".sql"] }]
}
`)
  write("index.ts", "import { query } from \"./query.sql\";\nexport const value: string = query.name;\n")
  write("query.sql", "name\n")
  write("node_modules/sql-mapper/package.json", `{
  "name": "sql-mapper",
  "version": "1.0.0",
  "typescript": { "contentMapper": { "exec": ["node", "./mapper.js"] } }
}
`)
  write("node_modules/sql-mapper/mapper.js", residentContentMapperScript)
  mapperLog := filepath.Join(root, "node_modules", "sql-mapper", "mapper.log")
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json", "--tsgo-args", `["--runExternalCode"]`}
  requireClosed := func(label string, opened int) {
    t.Helper()
    text, err := os.ReadFile(mapperLog)
    if err != nil {
      t.Fatalf("%s: the mapper never ran: %v", label, err)
    }
    methods := strings.Fields(string(text))
    count := func(method string) int {
      total := 0
      for _, logged := range methods {
        if logged == method {
          total++
        }
      }
      return total
    }
    if count("openProject") != opened || count("closeProject") != opened {
      t.Fatalf("%s: %d mapper projects opened and %d closed before the answer, want %d of each:\n%s", label, count("openProject"), count("closeProject"), opened, text)
    }
  }

  state := &transformServeState{}
  defer state.close()
  for index, label := range []string{"transform-serve initial", "transform-serve edit"} {
    if index == 1 {
      write("index.ts", "import { query } from \"./query.sql\";\nexport const value: string = query.name + \"!\";\n")
    }
    var out, errOut bytes.Buffer
    request := transformServeRequest{Nonce: "n" + label, Args: args}
    if err := state.answer(request, json.NewEncoder(&out), &errOut); err != nil {
      t.Fatalf("%s: answer: %v", label, err)
    }
    var response transformServeResponse
    if err := json.Unmarshal(out.Bytes(), &response); err != nil || response.Status != 0 {
      t.Fatalf("%s: response %q %q: %v", label, out.String(), errOut.String(), err)
    }
    requireClosed(label, index+1)
    if state.committed[""] == nil {
      t.Fatalf("%s: the host kept no Program to lend", label)
    }
  }
  state.close()

  if err := os.Remove(mapperLog); err != nil {
    t.Fatal(err)
  }
  opts, ok := parseHostOptions("serve", args, io.Discard, io.Discard)
  if !ok {
    t.Fatal("serve options were refused")
  }
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  opts.fs = overlay
  serve := &serveState{opts: opts, overlay: overlay}
  defer serve.close()
  if !serve.build() {
    t.Fatal("serve initial: the build failed")
  }
  requireClosed("serve initial", 1)
  var out bytes.Buffer
  update := `{"update":"index.ts","content":"import { query } from \"./query.sql\";\nexport const value: string = query.name + \"?\";\n"}`
  if err := serve.handle(update, json.NewEncoder(&out)); err != nil || !strings.Contains(out.String(), `"updated":true`) {
    t.Fatalf("serve edit: %q: %v", out.String(), err)
  }
  requireClosed("serve edit", 2)
  if serve.lender == nil {
    t.Fatal("serve edit: the host kept no Program to lend")
  }
}

// residentContentMapperScript is a content mapper speaking the compiler's
// JSON-RPC protocol over stdio. It maps a `.sql` file naming one column into a
// module exporting a `query` with that string property, and appends every
// request method it receives to mapper.log beside itself.
const residentContentMapperScript = `"use strict";
const fs = require("node:fs");
const path = require("node:path");
let buffer = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const headerEnd = buffer.indexOf("\r\n\r\n");
    if (headerEnd === -1) return;
    const length = Number(/Content-Length: *(\d+)/i.exec(buffer.subarray(0, headerEnd).toString("ascii"))[1]);
    if (buffer.length < headerEnd + 4 + length) return;
    const message = JSON.parse(buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8"));
    buffer = buffer.subarray(headerEnd + 4 + length);
    if (message.id === undefined || message.id === null) continue;
    fs.appendFileSync(path.join(__dirname, "mapper.log"), message.method + "\n");
    let result = null;
    if (message.method === "initialize") result = { positionEncoding: "utf-16", diagnosticSource: "sql" };
    if (message.method === "openProject") result = { configIdentity: "" };
    if (message.method === "transform") result = { text: "export declare const query: { " + message.params.content.trim() + ": string };\n", extension: ".ts" };
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), "utf8");
    process.stdout.write("Content-Length: " + body.length + "\r\n\r\n");
    process.stdout.write(body);
  }
});
`
