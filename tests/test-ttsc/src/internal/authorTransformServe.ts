import { AuthoredHostProcess } from "./AuthoredHostProcess";

/**
 * The host's side of the `transform-serve` protocol, as `utility.Host` in Go
 * writes it: the frame that ends standard error, then the reply line on
 * standard output. `transform_serve_answers_as_one_shot_transform_test.go` holds
 * the real writer to the same shape.
 *
 * @param handle Answer one request; `undefined` leaves it unanswered.
 */
export function authorTransformServe(
  handle: (
    request: authorTransformServe.IRequest,
    host: AuthoredHostProcess,
  ) => authorTransformServe.IReply | undefined,
): ReturnType<typeof AuthoredHostProcess.starter> {
  return AuthoredHostProcess.starter({
    line: (line, host) => {
      const request = JSON.parse(line) as authorTransformServe.IRequest;
      const reply = handle(request, host);
      if (reply === undefined) return;
      const frames = authorTransformServe.frames(request.nonce, reply);
      host.stderr.write(frames.stderr);
      host.stdout.write(frames.stdout);
    },
  });
}

export namespace authorTransformServe {
  /** One request line. */
  export interface IRequest {
    args: string[];
    environment: Record<string, string | null>;
    nonce: string;
    [reuse: string]: unknown;
  }

  /** What one generation prints, and the fields of its reply line. */
  export interface IReply {
    /** Text a plugin wrote before the reply. */
    before?: { stderr?: string; stdout?: string };

    /** Fields of the reply line beside the nonce. */
    reply: Record<string, unknown>;
  }

  /** The bytes of one answer on each stream. */
  export function frames(
    nonce: string,
    props: IReply,
  ): { stderr: string; stdout: string } {
    return {
      stderr: `${props.before?.stderr ?? ""}ttsc-transform-serve:${nonce}\n`,
      stdout: `${props.before?.stdout ?? ""}${JSON.stringify({
        ttscTransformServe: nonce,
        ...props.reply,
      })}\n`,
    };
  }
}
