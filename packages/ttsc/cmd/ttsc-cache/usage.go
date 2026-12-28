package main

import (
  "encoding/json"
  "errors"
  "strings"
)

type usageReceipt struct {
  Gets             int64               `json:"gets"`
  BaseHits         int64               `json:"baseHits"`
  OverlayHits      int64               `json:"overlayHits"`
  Misses           int64               `json:"misses"`
  Puts             int64               `json:"puts"`
  PutBytes         int64               `json:"putBytes"`
  BaseActionIDs    []string            `json:"baseActionIDs"`
  OverlayActionIDs []string            `json:"overlayActionIDs"`
  MissActionIDs    []string            `json:"missActionIDs"`
  PutActionIDs     []string            `json:"putActionIDs"`
  Truncated        bool                `json:"truncated"`
  Storage          *artifactAccounting `json:"storage,omitempty"`
}

const maxUsageActionIDs = 4096

func (usage *usageReceipt) record(destination *[]string, actionID string) {
  if len(usage.BaseActionIDs)+len(usage.OverlayActionIDs)+len(usage.MissActionIDs)+len(usage.PutActionIDs) >= maxUsageActionIDs {
    usage.Truncated = true
    return
  }
  *destination = append(*destination, actionID)
}

func validReceiptName(value string) bool {
  if len(value) != 32 {
    return false
  }
  for _, char := range value {
    if !strings.ContainsRune("0123456789abcdef", char) {
      return false
    }
  }
  return true
}

func writeUsageReceipt(store *artifactStore, usage usageReceipt) error {
  if !validReceiptName(store.receiptName) {
    return errors.New("invalid usage receipt name")
  }
  raw, err := json.Marshal(usage)
  if err != nil {
    return err
  }
  if len(raw) > 1<<20 {
    return errors.New("usage receipt exceeds one MiB")
  }
  return store.publish("receipts/"+randomName(), "receipts/"+store.receiptName, append(raw, '\n'))
}
