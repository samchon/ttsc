import type { OpenApi } from "@typia/interface";

/**
 * Standard OpenAPI path-item HTTP methods owned once by the Swagger bridge.
 *
 * @internal
 */
export const SWAGGER_METHODS = [
  "get",
  "post",
  "put",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
  "query",
] as const satisfies readonly OpenApi.Method[];
