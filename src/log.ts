function write(stream: NodeJS.WriteStream, msg: string): void {
  stream.write(msg + '\n');
}

export const log = {
  /** User-facing output → stdout. */
  line: (msg: string): void => write(process.stdout, msg),
  info: (msg: string): void => write(process.stderr, `info: ${msg}`),
  warn: (msg: string): void => write(process.stderr, `warn: ${msg}`),
  error: (msg: string): void => write(process.stderr, `error: ${msg}`),
  success: (msg: string): void => write(process.stderr, `ok: ${msg}`),
};
