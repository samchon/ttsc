/**
 * What a source loader asks of one opened local file.
 *
 * `fs.promises.open` answers with one. A test supplies its own to place a
 * change of the file between two of these calls.
 *
 * @internal
 */
export interface ILocalSource {
  stat: () => Promise<{ isFile: () => boolean; size: number }>;
  read: (
    target: Buffer,
    offset: number,
    length: number,
    position: null,
  ) => Promise<{ bytesRead: number }>;
  close: () => Promise<void>;
}
