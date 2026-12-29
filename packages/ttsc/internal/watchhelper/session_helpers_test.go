//go:build linux

package watchhelper

import (
  "bufio"
  "encoding/json"
  "io"
  "testing"
)

// session drives one helper over in-memory pipes.
type session struct {
  t      *testing.T
  stdin  *io.PipeWriter
  lines  chan Response
  exited chan int
}

func start(t *testing.T) *session {
  t.Helper()
  stdinReader, stdinWriter := io.Pipe()
  stdoutReader, stdoutWriter := io.Pipe()
  s := &session{
    t:      t,
    stdin:  stdinWriter,
    lines:  make(chan Response, 1024),
    exited: make(chan int, 1),
  }
  go func() {
    code := Run(stdinReader, stdoutWriter, io.Discard)
    stdoutWriter.Close()
    s.exited <- code
  }()
  go func() {
    scanner := bufio.NewScanner(stdoutReader)
    for scanner.Scan() {
      var response Response
      if err := json.Unmarshal(scanner.Bytes(), &response); err != nil {
        t.Errorf("malformed line %q: %v", scanner.Text(), err)
        continue
      }
      s.lines <- response
    }
    close(s.lines)
  }()
  t.Cleanup(func() { s.stdin.Close() })
  return s
}

func (s *session) send(request Request) {
  s.t.Helper()
  line, _ := json.Marshal(request)
  if _, err := s.stdin.Write(append(line, '\n')); err != nil {
    s.t.Fatalf("send %+v: %v", request, err)
  }
}

// until collects every line up to and including the first `matches` accepts.
func (s *session) until(matches func(Response) bool) []Response {
  s.t.Helper()
  var seen []Response
  for response := range s.lines {
    seen = append(seen, response)
    if matches(response) {
      return seen
    }
  }
  s.t.Fatalf("helper exited; saw %+v", seen)
  return nil
}

// sync asks for a sync and returns the lines that preceded its answer.
func (s *session) sync(id int64) []Response {
  s.t.Helper()
  s.send(Request{Op: "sync", ID: id})
  lines := s.until(func(r Response) bool { return r.ID == id && r.Synced })
  return lines[:len(lines)-1]
}

func (s *session) add(id int64, path string) {
  s.t.Helper()
  s.send(Request{Op: "add", ID: id, Path: path})
  lines := s.until(func(r Response) bool { return r.ID == id })
  if last := lines[len(lines)-1]; !last.Ready {
    s.t.Fatalf("add %d: %+v", id, last)
  }
}
