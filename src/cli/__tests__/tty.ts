import { PassThrough } from 'node:stream';

export function makeFakeTtyStreams(): {
  stdin: NodeJS.ReadStream;
  stdout: NodeJS.WriteStream;
  input: PassThrough;
  output: PassThrough;
} {
  const input = new PassThrough();
  const output = new PassThrough();
  const stdin = Object.assign(input, {
    isTTY: true,
    isRaw: false,
    setRawMode(mode: boolean) {
      this.isRaw = mode;
      return this;
    },
  }) as unknown as NodeJS.ReadStream;
  const stdout = Object.assign(output, {
    isTTY: true,
    columns: 100,
    rows: 30,
  }) as unknown as NodeJS.WriteStream;
  return { stdin, stdout, input, output };
}
