import type { BatchWorkspace } from "./BatchWorkspace";

/** A shared CLI graph or an independent watch fixture and its retention owner. */
export type NativeWatchWorkspace =
  | BatchWorkspace.Workspace
  | (Pick<BatchWorkspace.Workspace, "allocatedRoot" | "root" | "cache"> & {
      retain(reason: string): void;
    });
