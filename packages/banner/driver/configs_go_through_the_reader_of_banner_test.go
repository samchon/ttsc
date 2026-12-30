package banner

import (
  "maps"
  "os"
  "testing"
)

// TestConfigsGoThroughTheReaderOfBanner verifies what banner gives the loader
// that evaluates its configs.
//
// The loader is shared, so the name, the reader and the checks are all that make
// a config one of banner. A wrong name would put another plugin into every error,
// a wrong reader would accept what banner refuses, and other checks would refuse a
// config that ran before or run one with a type error.
//
//  1. Read the source of the reader from its file.
//  2. Compare it, the name and the checks with those of the loader.
//
// @evidence contracts/testing.md#behavioral-verification The loader that the hook of the plugin uses is compared.
// @evidence contracts/testing.md#independent-expectations The name and the checks are written out, and the source is read from the disk.
// @evidence contracts/testing.md#distinguishing-cases The three values are all that a plugin gives. What the reader accepts belongs to test_banner_config_reader_accepts_only_a_text, how it is run to TestAConfigIsEvaluatedByOneProcess and what the checks refuse to TestTheChecksOfAPluginJudgeItsConfigs.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit that reads one source file.
func TestConfigsGoThroughTheReaderOfBanner(t *testing.T) {
  reader, err := os.ReadFile("config_reader.cjs")
  if err != nil {
    t.Fatal(err)
  }
  if configs.Plugin != "banner" || configs.Reader != string(reader) {
    t.Errorf("the loader is of %q with the reader:\n%s", configs.Plugin, configs.Reader)
  }
  if want := map[string]any{"strict": true}; !maps.Equal(configs.Checks, want) {
    t.Errorf("the checks of a typed config are %v, want %v", configs.Checks, want)
  }
}
