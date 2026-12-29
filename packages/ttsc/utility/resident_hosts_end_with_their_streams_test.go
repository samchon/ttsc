package utility

import (
  "bytes"
  "encoding/json"
  "errors"
  "io"
  "path/filepath"
  "strings"
  "testing"
  "testing/iotest"
)

// brokenWriter refuses every write.
type brokenWriter struct{}

func (brokenWriter) Write([]byte) (int, error) { return 0, errors.New("broken pipe") }

// TestResidentHostsEndWithTheirStreams verifies when each resident host answers
// and with which status it ends.
//
// The launcher reads the status to tell a host that finished from one that lost
// its client. A host that goes on after a failed write answers nobody, and one
// that ends with 0 after a failed read looks finished.
//
//  1. Give every host a request without a final newline, blank lines, a broken
//     input, a broken output and a request it cannot decode.
//  2. Give the hosts the arguments they refuse, serve a project it cannot
//     start with, and name a working directory that is gone.
//  3. Compare the status, the number of answer lines and the reported reason.
//
// @evidence contracts/testing.md#behavioral-verification Each host runs its own request loop over authored streams, its error stream included.
// @evidence contracts/testing.md#independent-expectations The documented protocol gives each status, answer count and reason.
// @evidence contracts/testing.md#distinguishing-cases A clean end, a failed read, a failed write on either stream, and a malformed request that ends one host and is answered by the others.
// @evidence contracts/testing.md#execution-ownership In-package Go unit. Only the serve rows compile one small temporary source; the other rows load nothing.
func TestResidentHostsEndWithTheirStreams(t *testing.T) {
  root := writeCheckServeProject(t, "export const value = 1;\n")
  wrong := writeCheckServeProject(t, "export const value: number = 'text';\n")
  type host func(in io.Reader, out, errOut io.Writer, args []string) int
  serve := func(in io.Reader, out, errOut io.Writer, args []string) int {
    return serveSources(in, out, errOut, append([]string{"--cwd", root}, args...), nil, newAnswerMemory())
  }
  check := func(in io.Reader, out, errOut io.Writer, args []string) int {
    return serveChecks("check-serve", in, out, errOut, append([]string{"--cwd", root}, args...), nil, newAnswerMemory())
  }
  build := func(in io.Reader, out, errOut io.Writer, args []string) int {
    return serveChecks("build-serve", in, out, errOut, append([]string{"--cwd", root}, args...), nil, newAnswerMemory())
  }
  // The exported host writes its errors to the process, which has none to write.
  exported := func(in io.Reader, out, _ io.Writer, args []string) int {
    return RunBuildServe(in, out, append([]string{"--cwd", root}, args...))
  }
  // away is a request of a client whose folder is gone.
  away, err := json.Marshal(transformServeRequest{Nonce: "n", Args: []string{}, Cwd: filepath.Join(root, "missing")})
  if err != nil {
    t.Fatal(err)
  }
  lost := func(text string) io.Reader {
    return io.MultiReader(strings.NewReader(text), iotest.ErrReader(errors.New("lost client")))
  }
  for _, c := range []struct {
    name string
    run  host
    in   io.Reader
    args []string
    // noOutput and noErrors break one of the two streams.
    noOutput, noErrors bool
    status, answers    int
    reason             string
  }{
    {name: "serve: malformed requests", run: serve, in: strings.NewReader("{\n\n  \n{"), answers: 2},
    {name: "serve: broken input", run: serve, in: lost("{\n"), status: 2, answers: 1, reason: "serve: read error: lost client"},
    {name: "serve: broken output", run: serve, in: strings.NewReader("{\n"), noOutput: true, status: 2, reason: "serve: write error: broken pipe"},
    {name: "serve: a project that does not compile", run: serve, in: strings.NewReader("{\n"), args: []string{"--cwd", wrong}, status: 2, reason: "TS2322"},
    {name: "check-serve: malformed requests", run: check, in: strings.NewReader("{\n\n  \n{"), answers: 2},
    {name: "check-serve: no request", run: check, in: strings.NewReader("\n")},
    {name: "check-serve: broken input", run: check, in: lost("{\n"), status: 2, answers: 1, reason: "check-serve: read error: lost client"},
    {name: "check-serve: broken output", run: check, in: strings.NewReader("{\n"), noOutput: true, status: 2, reason: "check-serve: write error: broken pipe"},
    {name: "check-serve: refused arguments", run: check, in: strings.NewReader("{\n"), args: []string{"--tsgo-args", "{"}, status: 2, reason: "invalid --tsgo-args"},
    {name: "check-serve: --noEmit", run: check, in: strings.NewReader("{"), args: []string{"--noEmit"}, answers: 1},
    {name: "build-serve: no request", run: exported, in: strings.NewReader("\n")},
    {name: "build-serve: malformed requests", run: build, in: strings.NewReader("{\n{"), answers: 2},
    {name: "build-serve: broken input", run: build, in: lost(""), status: 2, reason: "build-serve: read error: lost client"},
    {name: "build-serve: broken output", run: build, in: strings.NewReader("{\n"), noOutput: true, status: 2, reason: "build-serve: write error: broken pipe"},
    {name: "build-serve: --noEmit", run: build, in: strings.NewReader("{"), args: []string{"--noEmit"}, status: 2, reason: "needs check-serve"},
    {name: "transform-serve: request", run: RunTransformServe, in: strings.NewReader("\n{\"nonce\":\"n\"}"), answers: 1, reason: transformServeStderrFrame("n")},
    {name: "transform-serve: refused arguments", run: RunTransformServe, in: strings.NewReader(`{"nonce":"n","args":["--tsgo-args","{"]}`), answers: 1, reason: "invalid --tsgo-args"},
    {name: "transform-serve: missing folder", run: RunTransformServe, in: bytes.NewReader(away), answers: 1, reason: "ttsc utility transform-serve: cwd: "},
    {name: "transform-serve: missing folder without an error output", run: RunTransformServe, in: bytes.NewReader(away), noErrors: true, status: 2},
    {name: "transform-serve: start arguments", run: RunTransformServe, in: strings.NewReader(`{"nonce":"n"}`), args: []string{"--cwd"}, status: 2, reason: "unexpected arguments"},
    {name: "transform-serve: malformed request", run: RunTransformServe, in: strings.NewReader("{\n{\"nonce\":\"n\"}\n"), status: 2, reason: "invalid request"},
    {name: "transform-serve: empty nonce", run: RunTransformServe, in: strings.NewReader("{\"nonce\":\"\"}\n{\"nonce\":\"n\"}\n"), status: 2, reason: "invalid request"},
    {name: "transform-serve: broken input", run: RunTransformServe, in: lost("{\"nonce\":\"n\"}\n"), status: 2, answers: 1, reason: "read error: lost client"},
    {name: "transform-serve: broken output", run: RunTransformServe, in: strings.NewReader("{\"nonce\":\"n\"}\n"), noOutput: true, status: 2, reason: "write error: broken pipe"},
    {name: "transform-serve: broken error output", run: RunTransformServe, in: strings.NewReader("{\"nonce\":\"n\"}\n"), noErrors: true, status: 2},
    {name: "transform-serve: impossible variable", run: RunTransformServe, in: strings.NewReader("{\"nonce\":\"n\",\"args\":[],\"environment\":{\"TTSC\\u0000UNIT\":\"x\"}}\n{\"nonce\":\"n\"}\n"), status: 2, reason: "invalid request environment"},
  } {
    var out, errOut bytes.Buffer
    var output, report io.Writer = &out, &errOut
    if c.noOutput {
      output = brokenWriter{}
    }
    if c.noErrors {
      report = brokenWriter{}
    }
    status := c.run(c.in, output, report, c.args)
    if answers := strings.Count(out.String(), "\n"); status != c.status || answers != c.answers || !strings.Contains(errOut.String(), c.reason) {
      t.Errorf("%s: status %d with %d answers, want %d with %d\n%s\n%s", c.name, status, answers, c.status, c.answers, &out, &errOut)
    }
  }
}
