package linthost

import (
  "bytes"
  "errors"
  "fmt"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestCommandFormatPublishesOverWhatItRead verifies a formatted file replaces
// only the text it was made from, because an editor or a generator can save the
// same file while the command runs.
//
//  1. Give the formatter a store that answers each write as a disk could: it
//     takes it, holds a newer save, lost the file, refuses, or changes again.
//  2. Require the exact writes, the final text, the counted edits and the exit
//     code with its report.
//  3. Require an error to stop the files behind it and to name its own.
//
// @evidence contracts/testing.md#behavioral-verification The publishing step of the format command decides every reaction. Only the reads and writes of the disk are answered here.
// @evidence contracts/testing.md#independent-expectations Every stored text and count is authored in the table.
// @evidence contracts/testing.md#distinguishing-cases A plain write stands beside a newer save that needs edits, needs none, or holds a syntax error. TestFixWriteKeepsEncodingAndOutsideSaves owns the store on a real disk.
// @evidence contracts/testing.md#execution-ownership The store is a map in memory.
func TestCommandFormatPublishesOverWhatItRead(t *testing.T) {
  rules, err := parseExternalConfigStore(map[string]any{"format": map[string]any{}}, "/project")
  if err != nil {
    t.Fatal(err)
  }
  formatter := newMemoryFormatter(t, rules, "/project")
  const read = "const a = 'x'\n"
  const settled = "const a = \"x\";\n"
  refused := errors.New("refused")
  cases := []struct {
    name, src string
    // saves are stored by something else, one before each write.
    saves []string
    // gone removes the file instead, and refuse fails the write.
    gone   bool
    refuse error
    want   string
    writes int
    edits  int
    // work sums both files: an edited text costs two walks and one parse, a
    // settled one a walk, and a text read again one more parse.
    work   formatWork
    failed string
    broken bool
  }{
    {name: "written", src: read, want: settled, writes: 1, edits: 2, work: formatWork{Walks: 4, Parsed: 2, Written: 2}},
    {name: "already settled", src: settled, want: settled, work: formatWork{Walks: 3, Parsed: 1, Written: 1}},
    {
      name: "saved meanwhile", src: read, saves: []string{"let b = 'y'\n"}, want: "let b = \"y\";\n",
      writes: 2, edits: 2, work: formatWork{Walks: 6, Parsed: 4, Written: 2},
    },
    {
      name: "saved twice", src: read, saves: []string{"b\n", "c\n"}, want: "c;\n",
      writes: 3, edits: 1, work: formatWork{Walks: 8, Parsed: 6, Written: 2},
    },
    {
      name: "saved settled", src: read, saves: []string{"b;\n"}, want: "b;\n",
      writes: 1, work: formatWork{Walks: 5, Parsed: 3, Written: 1},
    },
    {
      name: "saved with a syntax error", src: read, saves: []string{"let = = 'y'\n"}, want: "let = = 'y'\n",
      writes: 1, work: formatWork{Walks: 4, Parsed: 3, Written: 1}, broken: true,
    },
    {name: "removed meanwhile", src: read, gone: true, writes: 1, failed: "cannot read"},
    {name: "refused", src: read, refuse: refused, want: read, writes: 1, failed: "refused"},
    {
      name: "keeps changing", src: read, want: "j\n", writes: maxFormatPasses, failed: "keeps changing",
      saves: strings.SplitAfter("a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n", "\n")[:maxFormatPasses],
    },
  }
  for _, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      stored := map[string]string{"main.ts": c.src, "next.ts": read}
      saves, writes := slices.Clone(c.saves), 0
      store := sourceStore{
        replace: func(path, before, after string) (bool, error) {
          name := filepath.Base(path)
          if name == "main.ts" {
            writes++
            switch {
            case c.refuse != nil:
              return false, c.refuse
            case c.gone:
              delete(stored, name)
            case len(saves) > 0:
              stored[name], saves = saves[0], saves[1:]
            }
          }
          if stored[name] != before {
            return false, nil
          }
          stored[name] = after
          return true, nil
        },
        read: func(path string) (string, bool) {
          text, ok := stored[filepath.Base(path)]
          return text, ok
        },
      }
      outcome, work := formatter.publish(store, []formattedSource{
        formatter.format(parseSourceText(t, "/project/main.ts", c.src)),
        formatter.format(parseSourceText(t, "/project/next.ts", read)),
      })
      if stored["main.ts"] != c.want || writes != c.writes {
        t.Errorf("stored %q after %d writes, want %q after %d", stored["main.ts"], writes, c.want, c.writes)
      }
      var stdout, stderr bytes.Buffer
      code := outcome.report(&subcommandOpts{cwd: "/project", verbose: true}, &stdout, &stderr)
      if c.failed != "" {
        if code != 3 || stdout.Len() != 0 || !strings.Contains(stderr.String(), c.failed) {
          t.Errorf("code=%d stdout=%q stderr=%q, want 3 and %q", code, stdout.String(), stderr.String(), c.failed)
        }
        if c.refuse == nil && !strings.Contains(stderr.String(), "main.ts") {
          t.Errorf("the error does not name the file: %q", stderr.String())
        }
        if stored["next.ts"] != read {
          t.Errorf("the file behind the failure became %q", stored["next.ts"])
        }
        return
      }
      if work != c.work {
        t.Errorf("work %+v, want %+v", work, c.work)
      }
      wantCode, wantOut := 0, fmt.Sprintf("@ttsc/lint: formatted=%d edits\n", c.edits+2)
      if c.broken {
        wantCode, wantOut = 2, ""
      }
      if code != wantCode || stdout.String() != wantOut || (stderr.Len() != 0) != c.broken {
        t.Errorf("code=%d stdout=%q stderr=%q, want %d and %q", code, stdout.String(), stderr.String(), wantCode, wantOut)
      }
      if stored["next.ts"] != settled || outcome.edits != c.edits+2 || (len(outcome.unparsed) > 0) != c.broken {
        t.Errorf("next %q, %d edits, %d syntax errors, want %q, %d and broken=%t",
          stored["next.ts"], outcome.edits, len(outcome.unparsed), settled, c.edits+2, c.broken)
      }
    })
  }
}
