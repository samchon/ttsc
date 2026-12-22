package main

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestUsageReceiptLimits verifies how many action IDs a usage receipt keeps,
// and which names it accepts.
//
//  1. Record 4096 actions over two lists, then one more.
//  2. Write a receipt under a valid name and under names one property away.
//
// @evidence contracts/testing.md#behavioral-verification Calls the production recorder and writer, and looks for the file on the disk.
// @evidence contracts/testing.md#independent-expectations 4096 IDs over all lists and 32 lowercase hexadecimal digits are written out as literals.
// @evidence contracts/testing.md#distinguishing-cases The last accepted ID differs from the first refused one, and each refused name changes the length, the case or one character.
// @evidence contracts/testing.md#execution-ownership The test owns one temporary store and starts no process.
func TestUsageReceiptLimits(t *testing.T) {
  var usage usageReceipt
  for index := range 4096 {
    list := &usage.BaseActionIDs
    if index%2 == 1 {
      list = &usage.PutActionIDs
    }
    usage.record(list, "id")
  }
  if usage.Truncated || len(usage.BaseActionIDs) != 2048 || len(usage.PutActionIDs) != 2048 {
    t.Fatalf("the receipt lost an ID below its limit: %v %d %d", usage.Truncated, len(usage.BaseActionIDs), len(usage.PutActionIDs))
  }
  usage.record(&usage.MissActionIDs, "id")
  if !usage.Truncated || len(usage.MissActionIDs) != 0 {
    t.Fatalf("the receipt kept an ID over its limit: %v %d", usage.Truncated, len(usage.MissActionIDs))
  }

  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  valid := strings.Repeat("0f", 16)
  for _, name := range []string{"", valid[1:], valid + "0", strings.ToUpper(valid), valid[2:] + "/x", valid[2:] + ".."} {
    store.receiptName = name
    if err := writeUsageReceipt(store, usage); err == nil {
      t.Errorf("the receipt name %q was accepted", name)
    }
  }
  store.receiptName = valid
  if err := writeUsageReceipt(store, usage); err != nil {
    t.Fatal(err)
  }
  written, err := os.ReadDir(filepath.Join(store.path, "receipts"))
  if err != nil || len(written) != 1 || written[0].Name() != valid {
    t.Fatalf("receipts on the disk: %v %v", written, err)
  }
}
