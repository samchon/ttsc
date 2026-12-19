package utility

import (
  "bytes"
  "encoding/json"
  "strings"
  "testing"
)

// transformServeAnswer is one decoded answer: its frame, and what preceded the
// frame on standard output.
type transformServeAnswer struct {
  transformServeResponse
  Stdout string
}

// askTransformServe sends request to state and decodes its answer.
func askTransformServe(t *testing.T, state *transformServeState, request transformServeRequest) (transformServeAnswer, string) {
  t.Helper()
  var out, errOut bytes.Buffer
  if err := state.answer(request, &out, &errOut); err != nil {
    t.Fatalf("%s: answer: %v", request.Nonce, err)
  }
  at := strings.LastIndex(out.String(), `{"ttscTransformServe":`)
  if at < 0 {
    t.Fatalf("%s: no response line in %q", request.Nonce, out.String())
  }
  answer := transformServeAnswer{Stdout: out.String()[:at]}
  if err := json.Unmarshal(out.Bytes()[at:], &answer.transformServeResponse); err != nil || answer.Nonce != request.Nonce {
    t.Fatalf("%s: response %q: %v", request.Nonce, out.String()[at:], err)
  }
  stderr, framed := strings.CutSuffix(errOut.String(), transformServeStderrFrame(request.Nonce))
  if !framed {
    t.Fatalf("%s: standard error is not framed: %q", request.Nonce, errOut.String())
  }
  return answer, stderr
}
