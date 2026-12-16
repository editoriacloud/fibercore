/**
 * Scripted CLI device for tests and the conformance suite.
 *
 * It behaves like a real shell over a byte stream: echoes input, splits
 * output into small chunks (so split escape sequences and split prompts are
 * exercised), pages long output, asks for confirmations and can hang.
 * Recorded sessions from real OLTs replay through the same class
 * (FC-P5-001 §10).
 */

import type { ByteChannel } from './cli-session.ts';

export interface SimResponse {
  readonly output?: string;
  /** Mode after the command. */
  readonly mode?: string;
  /** Ask a yes/no question first; the answer selects the response. */
  readonly confirm?: { readonly prompt: string; readonly yes: SimResponse; readonly no: SimResponse; readonly yesWord?: string };
  /** Ask for optional parameters first (answered with Enter). */
  readonly ask?: string;
  /** Never answer (to test timeouts). */
  readonly hang?: boolean;
}

export interface ScriptedDeviceOptions {
  readonly mode: string;
  prompt(mode: string): string;
  handle(line: string, mode: string): SimResponse;
  readonly banner?: string;
  readonly pager?: { readonly text: string; readonly every: number };
  readonly chunk_size?: number;
  /** Wrap prompts in ANSI colour codes, as some firmware does. */
  readonly ansi?: boolean;
}

type Pending =
  | { kind: 'none' }
  | { kind: 'pager'; rest: string[]; mode: string }
  | { kind: 'confirm'; res: NonNullable<SimResponse['confirm']> }
  | { kind: 'ask'; res: SimResponse }
  | { kind: 'hang' };

export class ScriptedDevice implements ByteChannel {
  readonly received: string[] = [];
  private mode: string;
  private readonly opts: ScriptedDeviceOptions;
  private readonly listeners = new Set<(chunk: string) => void>();
  private readonly closeListeners = new Set<(reason?: Error) => void>();
  private input = '';
  private pending: Pending = { kind: 'none' };
  private started = false;

  constructor(opts: ScriptedDeviceOptions) {
    this.opts = opts;
    this.mode = opts.mode;
  }

  get currentMode(): string {
    return this.mode;
  }

  onData(listener: (chunk: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(listener: (reason?: Error) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(reason?: Error): void {
    for (const l of [...this.closeListeners]) l(reason);
  }

  write(data: string): void {
    if (data === '\x03') {
      this.pending = { kind: 'none' };
      this.input = '';
      this.emit(`^C\r\n${this.promptText()}`);
      return;
    }
    if (this.pending.kind === 'pager') {
      const p = this.pending;
      // Real devices erase the pager line with backspaces/CR before the next page.
      this.emit('\r' + ' '.repeat(this.opts.pager!.text.length) + '\r');
      this.pending = { kind: 'none' };
      this.page(p.rest, p.mode);
      return;
    }
    this.input += data;
    let nl: number;
    while ((nl = this.input.indexOf('\n')) >= 0) {
      const line = this.input.slice(0, nl).replace(/\r$/, '');
      this.input = this.input.slice(nl + 1);
      this.onLine(line);
    }
  }

  private onLine(line: string): void {
    if (!this.started) {
      this.started = true;
      this.emit((this.opts.banner ?? '') + '\r\n' + this.promptText());
      if (line === '') return;
    }
    const pending = this.pending;
    if (pending.kind === 'hang') return;
    if (pending.kind === 'confirm') {
      this.pending = { kind: 'none' };
      this.emit(line + '\r\n');
      const word = pending.res.yesWord ?? 'y';
      this.respond(line.trim() === word ? pending.res.yes : pending.res.no);
      return;
    }
    if (pending.kind === 'ask') {
      this.pending = { kind: 'none' };
      this.emit('\r\n');
      this.respond({ ...pending.res, ask: undefined });
      return;
    }
    this.received.push(line);
    this.emit(line + '\r\n'); // echo
    if (line.trim() === '') {
      this.emit(this.promptText());
      return;
    }
    this.respond(this.opts.handle(line.trim(), this.mode));
  }

  private respond(res: SimResponse): void {
    if (res.hang) {
      this.pending = { kind: 'hang' };
      return;
    }
    if (res.ask) {
      this.pending = { kind: 'ask', res };
      this.emit(res.ask);
      return;
    }
    if (res.confirm) {
      this.pending = { kind: 'confirm', res: res.confirm };
      this.emit(res.confirm.prompt);
      return;
    }
    const lines = (res.output ?? '').split('\n').filter((l, i, a) => !(i === a.length - 1 && l === ''));
    this.page(lines, res.mode ?? this.mode);
  }

  private page(lines: string[], nextMode: string): void {
    const pager = this.opts.pager;
    if (pager && lines.length > pager.every) {
      const now = lines.slice(0, pager.every);
      this.emit(now.map((l) => l + '\r\n').join('') + pager.text);
      this.pending = { kind: 'pager', rest: lines.slice(pager.every), mode: nextMode };
      return;
    }
    this.mode = nextMode;
    this.emit(lines.map((l) => l + '\r\n').join('') + this.promptText());
  }

  private promptText(): string {
    const p = this.opts.prompt(this.mode);
    return this.opts.ansi ? `\x1b[1;32m${p}\x1b[0m` : p;
  }

  private emit(text: string): void {
    const size = this.opts.chunk_size ?? 7;
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size));
    // Deliver asynchronously and strictly in order, like a socket.
    for (const c of chunks) {
      this.tail = this.tail.then(
        () =>
          new Promise<void>((r) =>
            setImmediate(() => {
              for (const l of [...this.listeners]) l(c);
              r();
            }),
          ),
      );
    }
  }

  private tail: Promise<void> = Promise.resolve();
}
