package driver_test

import (
  "errors"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPEnvelopesRouteByShapeAndKey Verifies what a message is to the proxy,
// and under which key its answer is awaited.
//
// The proxy forwards, answers or merges a message by its shape alone. Peers may
// write one number in several forms, so a key that followed the bytes would
// leave a request waiting, and a key that rounded would mix up two requests.
//
//  1. Decode each authored message.
//  2. Require exactly its class, its failure state and its key.
//  3. Require the refusal of malformed text and of another protocol version.
//
// @evidence contracts/testing.md#behavioral-verification ParseEnvelope, its four predicates and IDKey run on each authored message, and every result is compared.
// @evidence contracts/testing.md#independent-expectations JSON-RPC defines the classes by the presence of id and method; each key is the number in plain digits, or the string with its quotes, written here by hand.
// @evidence contracts/testing.md#distinguishing-cases Request, notification, answer, failure and null failure stand beside each other; numbers come padded, negative, fractional, in both exponent letters, beyond the exact range of a float and beyond int64; a string of digits differs from the number; four other shapes and broken text have no key.
// @evidence contracts/testing.md#execution-ownership This Go unit decodes literal bytes in process, without a session or a transport.
func TestLSPEnvelopesRouteByShapeAndKey(t *testing.T) {
  for _, test := range []struct{ body, class, key string }{
    {`{"jsonrpc":"2.0","id":  42 ,"method":"initialize","params":{}}`, "request", "42"},
    {`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{}}`, "notification", ""},
    {`{"method":"x"}`, "notification", ""},
    {`{"jsonrpc":"2.0","id":"abc","result":[]}`, "response", `"abc"`},
    {`{"jsonrpc":"2.0","id":9,"error":{"code":-1,"message":"boom"}}`, "failure", "9"},
    {`{"jsonrpc":"2.0","id":9,"result":null,"error":null}`, "response", "9"},
    {`{"id":"42","result":[]}`, "response", `"42"`},
    {`{"id":-7,"result":[]}`, "response", "-7"},
    {`{"id":-7.0,"result":[]}`, "response", "-7"},
    {`{"id":1.0,"result":[]}`, "response", "1"},
    {`{"id":1.5,"result":[]}`, "response", "1.5"},
    {`{"id":1e2,"result":[]}`, "response", "100"},
    {`{"id":1E2,"result":[]}`, "response", "100"},
    {`{"id":1e16,"result":[]}`, "response", "1e16"},
    {`{"id":9999999999999999998,"result":[]}`, "response", "9999999999999999998"},
    {`{"id":9999999999999999999,"result":[]}`, "response", "9999999999999999999"},
    {`{"id":true,"result":[]}`, "response", ""},
    {`{"id":null,"result":[]}`, "response", ""},
    {`{"id":[1],"result":[]}`, "response", ""},
    {`{"id":{"k":1},"result":[]}`, "response", ""},
  } {
    t.Run(test.body, func(t *testing.T) {
      envelope, err := driver.ParseEnvelope([]byte(test.body))
      if err != nil {
        t.Fatal(err)
      }
      answer := test.class == "response" || test.class == "failure"
      if envelope.IsRequest() != (test.class == "request") ||
        envelope.IsNotification() != (test.class == "notification") ||
        envelope.IsResponse() != answer ||
        envelope.IsErrorResponse() != (test.class == "failure") {
        t.Errorf("want a %s, got %+v", test.class, envelope)
      }
      if key := envelope.IDKey(); key != test.key {
        t.Errorf("key %q, want %q", key, test.key)
      }
    })
  }
  if key := (driver.Envelope{ID: []byte(`{`)}).IDKey(); key != "" {
    t.Errorf("a broken id has the key %q", key)
  }
  if _, err := driver.ParseEnvelope([]byte("not json")); err == nil || errors.Is(err, driver.ErrInvalidJSONRPC) {
    t.Errorf("malformed text: %v", err)
  }
  if _, err := driver.ParseEnvelope([]byte(`{"jsonrpc":"1.0","method":"x"}`)); !errors.Is(err, driver.ErrInvalidJSONRPC) {
    t.Errorf("another version: %v", err)
  }
}
