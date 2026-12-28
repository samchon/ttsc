/**
 * Starting, watching and ending processes, for ttsc and the packages around it
 * (`ttsc/internal/process`).
 */
export * from "../../internal/HeldTerminationSignals";
export * from "../../internal/ProcessIdentity";
export * from "../../internal/probeLocalProcess";
export * from "../../launcher/internal/runtime/ProcessTree";
export * from "./CallbackScope";
export * from "./LineHost";
export * from "./LineRequests";
export * from "./StartedChild";
export * from "./runSynchronously";
