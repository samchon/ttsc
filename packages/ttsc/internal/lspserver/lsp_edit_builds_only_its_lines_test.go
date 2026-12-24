package lspserver

import (
  "fmt"
  "io"
  "reflect"
  "runtime"
  "strings"
  "testing"
)

// TestLSPEditBuildsOnlyItsLines verifies the live text of a document after any
// edit, and that a keystroke does not build the document again.
//
// The text was one string: each keystroke copied all of it, and each position
// was found by reading it from the start.
//
//  1. Apply every range of every short text over the characters that decide a
//     line and a column, and compare with the same edit on one string.
//  2. Require the exact text before a cursor, which a completion trigger reads.
//  3. Type in a large document with a completion request after every keystroke
//     and bound the bytes this allocates by one copy of the document.
//  4. Require the typed text in the buffer the formatter and the daemon get.
//
// @evidence contracts/testing.md#behavioral-verification The real line store takes every edit, and the real proxy handles the change and completion messages of the large document.
// @evidence contracts/testing.md#independent-expectations A plain string splice gives the text of each edit, and cutting that text anew gives its lines. The bytes are counted by the Go runtime.
// @evidence contracts/testing.md#distinguishing-cases The texts join and part "\r" and "\n" at both edges of an edit, hold a character of two UTF-16 units, and end with and without a line ending. Ranges outside the text are refused and change nothing.
// @evidence contracts/testing.md#execution-ownership In-package Go unit on discarded streams; it starts no process.
func TestLSPEditBuildsOnlyItsLines(t *testing.T) {
  texts := []string{""}
  for start := 0; strings.Count(texts[start], "|") < 3; start++ {
    for _, piece := range []string{"a", "\r", "\n", "\U0001F600"} {
      texts = append(texts, texts[start]+piece+"|")
    }
  }
  var positions []lspPositionWire
  for line := range 5 {
    for character := range 4 {
      positions = append(positions, lspPositionWire{Line: line, Character: character})
    }
  }
  accepted, refused := 0, 0
  for _, marked := range texts {
    text := strings.ReplaceAll(marked, "|", "")
    for _, start := range positions {
      from, okFrom := lspPositionToByteOffset(text, start)
      prefix, okPrefix := newDocumentLines(text).linePrefix(start)
      if okPrefix != okFrom || (okFrom && prefix != text[strings.LastIndexAny(text[:from], "\r\n")+1:from]) {
        t.Fatalf("the prefix of %+v in %q is %q, %v", start, text, prefix, okPrefix)
      }
      for _, end := range positions {
        to, okTo := lspPositionToByteOffset(text, end)
        for _, insert := range []string{"", "b", "\r", "\n", "\rb\n"} {
          lines := newDocumentLines(text)
          want, wantOK := text, okFrom && okTo && from <= to
          if wantOK {
            want = text[:from] + insert + text[to:]
            accepted++
          } else {
            refused++
          }
          ok := lines.replace(lspRangeWire{Start: start, End: end}, insert)
          cut := append([]string(nil), lines.lines...)
          if ok != wantOK || lines.size != len(want) || lines.String() != want || !reflect.DeepEqual(cut, newDocumentLines(want).lines) || !reflect.DeepEqual(lines.lines, cut) {
            t.Fatalf("%q in %+v..%+v of %q gave %q (%v), want %q (%v)", insert, start, end, text, cut, ok, want, wantOK)
          }
        }
      }
    }
  }
  if accepted == 0 || refused == 0 {
    t.Fatalf("%d edits were accepted and %d refused", accepted, refused)
  }

  if prefix, ok := newDocumentLines("/**\n * @evidence docs/spec.md#pri").linePrefix(lspPositionWire{Line: 1, Character: 29}); !ok || prefix != " * @evidence docs/spec.md#pri" {
    t.Fatalf("the prefix of the last line is %q, %v", prefix, ok)
  }

  const uri = "untitled:large.ts"
  const keystrokes = 64
  text := strings.Repeat(strings.Repeat("x", 1023)+"\n", 2048)
  proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: nearestCompletionHintSource{}})
  if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(uri, text), nil); err != nil {
    t.Fatal(err)
  }
  var before, after runtime.MemStats
  runtime.ReadMemStats(&before)
  for index := range keystrokes {
    for _, body := range []string{
      fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":%q,"version":%d},"contentChanges":[{"range":{"start":{"line":1024,"character":%d},"end":{"line":1024,"character":%d}},"text":"y"}]}}`, uri, index+2, index, index),
      fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"textDocument/completion","params":{"textDocument":{"uri":%q},"position":{"line":1024,"character":%d}}}`, index, uri, index+1),
    } {
      if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), nil); err != nil {
        t.Fatal(err)
      }
    }
  }
  runtime.ReadMemStats(&after)
  if built := after.TotalAlloc - before.TotalAlloc; built > uint64(len(text)) {
    t.Errorf("%d keystrokes in a document of %d bytes allocated %d bytes", keystrokes, len(text), built)
  }
  want := text[:1024*1024] + strings.Repeat("y", keystrokes) + text[1024*1024:]
  if live, held := proxy.cachedDocumentText(uri); !held || live != want {
    t.Error("the cached text is not the document that was typed")
  }
  if overlays := proxy.documentOverlays(); len(overlays) != 1 || overlays[0].URI != uri || overlays[0].Text != want {
    t.Error("the daemon would not get the document that was typed")
  }
}
