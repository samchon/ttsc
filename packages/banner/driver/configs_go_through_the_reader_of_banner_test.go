package banner

import (
  "os"
  "testing"
)

// TestConfigsGoThroughTheReaderOfBanner verifies what banner gives the loader
// that evaluates its configs.
//
// The loader is shared, so the name and the reader are all that make a config one
// of banner. A wrong name would put another plugin into every error, and a wrong
// reader would accept what banner refuses.
//
//  1. Read the source of the reader from its file.
//  2. Compare it and the name with those of the loader.
//
// @evidence contracts/testing.md#behavioral-verification The loader that the hook of the plugin uses is compared.
// @evidence contracts/testing.md#independent-expectations The name is written out, and the source is read from the disk.
// @evidence contracts/testing.md#distinguishing-cases The two values are all that a plugin gives. What the reader accepts belongs to test_banner_config_reader_accepts_only_a_text, and how it is run to TestAConfigIsEvaluatedByOneProcess.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit that reads one source file.
func TestConfigsGoThroughTheReaderOfBanner(t *testing.T) {
  reader, err := os.ReadFile("config_reader.cjs")
  if err != nil {
    t.Fatal(err)
  }
  if configs.Plugin != "banner" || configs.Reader != string(reader) {
    t.Errorf("the loader is of %q with the reader:\n%s", configs.Plugin, configs.Reader)
  }
}
