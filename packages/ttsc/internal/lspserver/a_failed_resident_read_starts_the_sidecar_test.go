package lspserver

import (
  "errors"
  "slices"
  "strings"
  "testing"
)

// TestAFailedResidentReadStartsTheSidecar verifies who answers a read of a
// plugin with a resident host.
//
// The resident host holds the project, so it is asked first and a second process
// starts only where it cannot answer. An older plugin may not know a newer verb,
// which its one-shot form or the absence of an answer settles. Diagnostics and
// code actions belong to the first protocol: every resident host knows them, and
// an error of theirs would only be paid for twice.
//
//  1. Route each verb past a resident host that answers, fails or is absent, and
//     require the calls, the body and the error.
//  2. Decode replies of a resident host: a result, a status with and without a
//     text, a cut one and one behind the limit.
//  3. Hand a failed reply to the routing.
//
// @evidence contracts/testing.md#behavioral-verification runNativePluginRead calls supplied hosts, and decodeNativeResidentReply and nativeResidentResult read replies. The calls, the bodies and the texts of the errors are compared.
// @evidence contracts/testing.md#independent-expectations Each row states the calls, whose body has to arrive and the literal error.
// @evidence contracts/testing.md#distinguishing-cases The same failure ends a document verb and is retried for every other one. A direct failure stays the answer. A blank text of a failure leaves its status as the reason.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit whose two hosts are functions. No process and no pipe takes part.
func TestAFailedResidentReadStartsTheSidecar(t *testing.T) {
  residentFailure, directFailure := errors.New("resident unsupported"), errors.New("direct failure")
  both, one := []string{"resident", "direct"}, []string{"resident"}
  for _, row := range []struct {
    command          string
    served           bool
    resident, direct error
    calls            []string
    body             string
    want             error
  }{
    {"lsp-diagnostics", true, nil, nil, one, "resident", nil},
    {"lsp-diagnostics", true, residentFailure, nil, one, "resident", residentFailure},
    {"lsp-diagnostics", false, residentFailure, nil, both, "direct", nil},
    {"lsp-code-actions", true, residentFailure, nil, one, "resident", residentFailure},
    {"lsp-project-diagnostics", true, nil, nil, one, "resident", nil},
    {"lsp-project-diagnostics", true, residentFailure, nil, both, "direct", nil},
    {"lsp-hints", true, residentFailure, nil, both, "direct", nil},
    {"lsp-hints", false, nil, directFailure, both, "direct", directFailure},
    {"lsp-command-ids", true, nil, nil, one, "resident", nil},
    {"lsp-command-ids", true, residentFailure, nil, both, "direct", nil},
    {"lsp-code-action-kinds", true, nil, nil, one, "resident", nil},
    {"lsp-code-action-kinds", false, nil, directFailure, both, "direct", directFailure},
    {"project-inputs", true, nil, nil, one, "resident", nil},
    {"project-inputs", true, residentFailure, nil, both, "direct", nil},
  } {
    for _, args := range [][]string{nil, {"literal source", "--opaque={}"}} {
      var calls []string
      call := func(host, command string, supplied []string) []byte {
        calls = append(calls, host)
        if command != row.command || !slices.Equal(supplied, args) {
          t.Errorf("the %s host was asked %s %v, want %s %v", host, command, supplied, row.command, args)
        }
        return []byte(host)
      }
      body, err := runNativePluginRead(row.command, args,
        func(command string, supplied []string) ([]byte, bool, error) {
          return call("resident", command, supplied), row.served, row.resident
        },
        func(command string, supplied []string) ([]byte, error) {
          return call("direct", command, supplied), row.direct
        },
      )
      if !slices.Equal(calls, row.calls) || string(body) != row.body || err != row.want {
        t.Errorf("%s, served %t with %v: %v gave %q, %v, want %v, %q, %v", row.command, row.served, row.resident, calls, body, err, row.calls, row.body, row.want)
      }
    }
  }

  plugin := NativeLSPPluginEntry{Name: "@ttsc/staged"}
  for _, row := range []struct{ reply, body, reason string }{
    {reply: `{"result":[{"code":"direct"}],"code":0}`, body: `[{"code":"direct"}]`},
    {reply: `{"result":null,"code":2}`, reason: "ttscserver: @ttsc/staged lsp-hints (resident) exit 2"},
    {reply: `{"result":null,"code":3,"error":" \n"}`, reason: "ttscserver: @ttsc/staged lsp-hints (resident) exit 3"},
    // Worded as the one-shot verb words it, so both ways report one cause.
    {reply: `{"result":null,"code":2,"error":" missing URI argument\n"}`, reason: "ttscserver: @ttsc/staged lsp-hints failed: missing URI argument"},
  } {
    response, err := decodeNativeResidentReply([]byte(row.reply))
    if err != nil {
      t.Errorf("%s: %v", row.reply, err)
      continue
    }
    body, served, err := nativeResidentResult(plugin, "lsp-hints", response)
    reason := ""
    if err != nil {
      reason = err.Error()
    }
    if string(body) != row.body || !served || reason != row.reason {
      t.Errorf("%s: %q, served %t, %q, want %q, %q", row.reply, body, served, reason, row.body, row.reason)
    }
  }
  full := `"` + strings.Repeat("x", 4*1024*1024-2) + `"`
  if response, err := decodeNativeResidentReply([]byte(`{"result":` + full + `,"code":0}`)); err != nil || string(response.Result) != full {
    t.Errorf("a result of the whole limit has %d bytes, %v", len(response.Result), err)
  }
  if _, err := decodeNativeResidentReply([]byte(`{"result":"x` + full[1:] + `,"code":0}`)); err == nil || err.Error() != "resident result exceeds 4194304 bytes" {
    t.Errorf("one byte more gave %v", err)
  }
  if response, err := decodeNativeResidentReply([]byte(`{"result":`)); err == nil {
    t.Errorf("a cut reply gave %+v", response)
  }

  failed := serveClientResponse{Code: 2}
  for command, want := range map[string]string{
    "lsp-hints":               "direct",
    "lsp-project-diagnostics": "direct",
    "lsp-diagnostics":         "",
    "lsp-code-actions":        "",
  } {
    body, err := runNativePluginRead(command, nil,
      func(command string, _ []string) ([]byte, bool, error) {
        return nativeResidentResult(plugin, command, failed)
      },
      func(string, []string) ([]byte, error) { return []byte("direct"), nil },
    )
    if string(body) != want || (err == nil) != (want != "") {
      t.Errorf("%s behind a failed reply: %q, %v, want %q", command, body, err, want)
    }
  }
}
