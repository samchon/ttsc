import type { ILocalSource } from "./ILocalSource";

/**
 * Shared bounded local-file reader, UTF-8 decoder and error-message helper for
 * the Evidence bridge loaders.
 *
 * Each loader opens a local source once, rejects non-files and inputs larger
 * than 16 MiB (checked at admission and again while streaming up to one
 * sentinel byte past the limit), reuses 64 KiB backing buffers across short
 * reads, and always awaits `close()` on the acquired handle.
 *
 * @internal
 */
export namespace LocalSource {
  /** Maximum accepted raw byte size of one local Swagger or Prisma input. */
  export const MAX_BYTES: number = 16 * 1024 * 1024;

  const UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

  /**
   * Reads one local file through a single handle, bounded to {@link MAX_BYTES}
   * plus one sentinel byte.
   */
  export const read = async (
    location: string,
    open: (location: string, flags: "r") => Promise<ILocalSource>,
    errors: {
      notFile: () => Error;
      tooLarge: () => Error;
    },
  ): Promise<Buffer> => {
    const handle = await open(location, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw errors.notFile();
      if (stat.size > MAX_BYTES) throw errors.tooLarge();
      const chunks: Buffer[] = [];
      let length = 0;
      let chunk = Buffer.allocUnsafe(64 * 1024);
      let used = 0;
      while (true) {
        const { bytesRead } = await handle.read(
          chunk,
          used,
          Math.min(chunk.length - used, MAX_BYTES - length + 1),
          null,
        );
        if (bytesRead === 0) {
          if (used > 0) chunks.push(chunk.subarray(0, used));
          break;
        }
        length += bytesRead;
        if (length > MAX_BYTES) throw errors.tooLarge();
        used += bytesRead;
        if (used === chunk.length) {
          chunks.push(chunk);
          chunk = Buffer.allocUnsafe(
            Math.min(64 * 1024, MAX_BYTES - length + 1),
          );
          used = 0;
        }
      }
      return Buffer.concat(chunks, length);
    } finally {
      await handle.close();
    }
  };

  /** Decodes raw UTF-8 bytes strictly, rejecting invalid byte sequences. */
  export const decodeUtf8 = (content: Uint8Array): string =>
    UTF8_DECODER.decode(content);

  /** Extracts a readable string from an unknown thrown value. */
  export const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);
}
