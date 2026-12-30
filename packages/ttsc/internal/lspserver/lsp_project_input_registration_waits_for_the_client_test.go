package lspserver

import (
  "bytes"
  "path/filepath"
  "testing"
)

// TestLSPProjectInputRegistrationWaitsForTheClient verifies when the proxy asks
// the client to watch the inputs of the project.
//
// The protocol allows no request to the client before its `initialized`
// notification. The plugins can know their inputs earlier than that, so the
// proxy has to keep them and register them then.
//
//  1. Publish inputs before the client is ready, and require no request.
//  2. Tell that the client is ready, and require one registration.
//  3. Tell the same for a source that declares no inputs, and require silence.
//
// @evidence contracts/testing.md#behavioral-verification The editor receives its first frame only after the notification, and that frame registers a watcher.
// @evidence contracts/testing.md#independent-expectations The expected method is the constant of the protocol, and the count of requests is a literal.
// @evidence contracts/testing.md#distinguishing-cases The inputs are the same before and after the notification. The second source differs in that it cannot declare any.
// @evidence contracts/testing.md#execution-ownership The unit calls the real registration code with a source and a stream of its own. No editor runs and no file is watched.
func TestLSPProjectInputRegistrationWaitsForTheClient(t *testing.T) {
  output := &bytes.Buffer{}
  root := filepath.ToSlash(t.TempDir())
  source := &mutableProjectInputRegistrationSource{snapshot: LSPProjectInputSnapshot{Root: root, Files: []string{root + "/rules.txt"}}}
  proxy := NewProxy(ProxyOptions{EditorOut: output, Source: source})
  proxy.projectInputWatchDynamic = true
  proxy.projectInputWatchRelative = true
  proxy.projectInputsRefreshed()
  if output.Len() != 0 || len(proxy.pendingClientRequests) != 0 {
    t.Fatalf("a client that is not ready received %q", output)
  }
  proxy.projectInputWatchInitialized()
  if frames := stateFrames(t, output); len(frames) != 1 || frames[0].Method != methodRegisterCapability || len(proxy.pendingClientRequests) != 1 {
    t.Fatalf("a ready client received %q, want one registration", output)
  }

  output.Reset()
  proxy = NewProxy(ProxyOptions{EditorOut: output})
  proxy.projectInputWatchDynamic = true
  proxy.projectInputWatchRelative = true
  proxy.projectInputWatchInitialized()
  if output.Len() != 0 || len(proxy.pendingClientRequests) != 0 {
    t.Fatalf("a source without inputs made the client receive %q", output)
  }
}
