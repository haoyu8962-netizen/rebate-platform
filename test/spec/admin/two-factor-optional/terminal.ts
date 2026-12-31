// 仅供隔离容器的建号子进程预加载。每次读一行时才送入下一条测试输入。
import { randomBytes } from 'node:crypto';
import { PassThrough } from 'node:stream';

const password = randomBytes(24).toString('hex');
const replies = ['yes', password, password];
const input = new PassThrough();
Object.assign(input, {
  isTTY: true,
  setRawMode(enabled: boolean) {
    if (enabled) {
      process.stderr.write('[terminal-read]\n');
      const line = replies.shift();
      queueMicrotask(() => input.write(line === undefined ? '\u0004' : `${line}\r`));
    }
  },
});
Object.defineProperty(process, 'stdin', { value: input });
Object.defineProperty(process.stdout, 'isTTY', { value: true });
