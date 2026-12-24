import { unpluginState } from "ttsc/internal/unplugin-state";

/**
 * Name of the shared compile store below the per-user state directory
 * (`userStateDirectory`). It names no process, so every session of the user
 * finds what an earlier one compiled (samchon/ttsc#1483). `ttsc clean` finds
 * the project's compiles there by the same name (samchon/ttsc#2688).
 */
export const SHARED_COMPILE_STORE = unpluginState.COMPILES;
