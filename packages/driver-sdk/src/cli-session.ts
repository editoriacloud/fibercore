/**
 * CLI session engine: turns an interactive byte stream (SSH shell or telnet)
 * into "run command, get clean output, or a typed error".
 *
 * Vendor differences are data in a CliDialect (prompts, pager, prompts that
 * ask for input, error patterns, mode transitions), so new vendors rarely
 * need engine code.
 *
 * Guarantees:
 *  - One command at a time per session (internal FIFO queue).
 *  - Pager prompts are answered and removed from the output.
 *  - Confirmation prompts are refused unless the caller passed `confirm`.
 *  - ANSI escapes, backspaces and carriage returns are removed; the echoed
 *    command and the trailing prompt are cut off.
 *  - Output matching an error pattern raises `command_rejected`.
 *  - Timeouts and an output cap protect the worker from a stuck device.
 */

import type { CliRunOptions, SafeCommand } from './types.ts';
import { DriverError } from './types.ts';

/** Raw interactive channel provided by the SSH/telnet transport. */
export interface ByteChannel {
  write(data: string): void;
  /** Subscribe to decoded text chunks. Returns an unsubscribe function. */
  onData(listener: (chunk: string) => void): () => void;
  onClose(listener: (reason?: Error) => void): () => void;
}

export interface PromptRule {
  /**
   * Mode class this prompt indicates. A function derives it from the match,
   * e.g. Huawei "(config-if-gpon-0/1)#" → "interface gpon 0/1".
   */
  readonly mode: string | ((match: RegExpExecArray) => string);
  /** Must match at the very end of the cleaned buffer. */
  readonly pattern: RegExp;
}

export interface AnswerRule {
  readonly pattern: RegExp;
  /** Text written when the pattern appears at the end of the buffer. */
  readonly answer: string;
}

export interface ConfirmRule {
  readonly pattern: RegExp;
  readonly yes: string;
  readonly no: string;
}

export interface CliDialect {
  readonly name: string;
  readonly prompts: readonly PromptRule[];
  /** Pager prompts, e.g. Huawei "---- More ( Press 'Q' to break ) ----". */
  readonly pagers: readonly AnswerRule[];
  /** Input prompts answered automatically (Huawei "{ <cr>|... }:" → Enter). */
  readonly auto_answers: readonly AnswerRule[];
  /** Yes/no prompts that require explicit consent from the caller. */
  readonly confirmations: readonly ConfirmRule[];
  /** Output patterns meaning the device rejected the command. */
  readonly errors: readonly RegExp[];
  /** Commands that move from one mode to another, e.g. privileged → config. */
  transition(from: string, to: string): readonly SafeCommand[];
  /**
   * Maps a logical mode to the prompt class that shows it. Needed when a
   * prompt does not name the interface (ZTE "(config-if)#" for every
   * interface). Defaults to identity.
   */
  classify?(mode: string): string;
  /** Commands run once after login (disable paging, set terminal width). */
  readonly setup?: readonly SafeCommand[];
}

export interface CliEngineOptions {
  readonly default_timeout_ms?: number;
  readonly max_output_bytes?: number;
  readonly line_ending?: string;
  /**
   * Quiet time after a prompt match before the command counts as finished.
   * Output can contain prompt-like lines whose newline has not arrived yet;
   * any further data within this window cancels the match.
   */
  readonly prompt_settle_ms?: number;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Za-z0-9]|\x1b[=>78]/g;

/** Removes ANSI escapes, applies backspaces and normalises line endings. */
export function cleanTerminalText(input: string): string {
  let s = input.replace(ANSI, '');
  // Apply backspaces: "abc\b\bX" → "aX". Some CLIs redraw the pager line this way.
  if (s.includes('\b')) {
    const out: string[] = [];
    for (const ch of s) {
      if (ch === '\b') out.pop();
      else out.push(ch);
    }
    s = out.join('');
  }
  s = s.replace(/\r+\n/g, '\n');
  // A bare CR means "return to line start": keep what was written after it.
  s = s
    .split('\n')
    .map((line) => {
      const i = line.lastIndexOf('\r');
      return i >= 0 ? line.slice(i + 1) : line;
    })
    .join('\n');
  return s;
}

function endsWith(buffer: string, pattern: RegExp): RegExpExecArray | null {
  const tail = buffer.slice(-1024);
  const re = new RegExp(`(?:${pattern.source})[ \\t]*$`, pattern.flags.replace('g', ''));
  return re.exec(tail);
}

export class CliEngine {
  private readonly channel: ByteChannel;
  private readonly dialect: CliDialect;
  private readonly opts: Required<CliEngineOptions>;
  private queue: Promise<unknown> = Promise.resolve();
  private mode = 'unknown';
  private closed: Error | null = null;

  constructor(channel: ByteChannel, dialect: CliDialect, options: CliEngineOptions = {}) {
    this.channel = channel;
    this.dialect = dialect;
    this.opts = {
      default_timeout_ms: options.default_timeout_ms ?? 30_000,
      max_output_bytes: options.max_output_bytes ?? 4 * 1024 * 1024,
      line_ending: options.line_ending ?? '\n',
      prompt_settle_ms: options.prompt_settle_ms ?? 20,
    };
    channel.onClose((reason) => {
      this.closed = reason ?? new Error('channel closed');
    });
  }

  get currentMode(): string {
    return this.mode;
  }

  /** Waits for the first prompt after login, then runs dialect setup commands. */
  async ready(timeoutMs = this.opts.default_timeout_ms): Promise<void> {
    await this.enqueue(async () => {
      await this.exchange(null, { timeout_ms: timeoutMs });
      for (const c of this.dialect.setup ?? []) await this.exchange(c, {});
    });
  }

  /** Runs one command, switching mode first if `options.mode` is given. */
  run(command: SafeCommand, options: CliRunOptions = {}): Promise<string> {
    return this.enqueue(async () => {
      if (options.mode && options.mode !== this.mode) {
        for (const t of this.dialect.transition(this.mode, options.mode)) await this.exchange(t, {});
        if (this.classify(this.mode) !== this.classify(options.mode)) {
          throw new DriverError('command_rejected', `could not enter mode "${options.mode}" (now "${this.mode}")`, { retryable: false });
        }
        this.mode = options.mode; // the prompt class matches; keep the precise logical mode
      }
      return this.exchange(command, options);
    });
  }

  private classify(mode: string): string {
    return this.dialect.classify ? this.dialect.classify(mode) : mode;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Sends one line (or nothing) and collects output up to the next prompt. */
  private exchange(command: SafeCommand | null, options: CliRunOptions): Promise<string> {
    if (this.closed) return Promise.reject(new DriverError('device_unreachable', `session closed: ${this.closed.message}`));
    const timeoutMs = options.timeout_ms ?? this.opts.default_timeout_ms;

    return new Promise<string>((resolve, reject) => {
      // Complete lines are cleaned once and appended to `done`. The last,
      // unfinished line stays raw in `partial` and is re-cleaned on every
      // chunk: a CR, backspace or escape sequence split across network reads
      // then still applies to the right text, and prompts (which never end
      // in a newline) are found in it.
      let done = '';
      let partial = '';
      let settled = false;
      let confirmed = false;
      let pendingRefusal: DriverError | null = null;
      let settleTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (err: Error | null, value?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearTimeout(settleTimer);
        unsubscribe();
        unsubscribeClose();
        if (err) reject(err);
        else resolve(value!);
      };

      const timer = setTimeout(() => {
        // Ctrl-C to abandon whatever the device is doing, so the next command starts clean.
        this.channel.write('\x03');
        finish(new DriverError('timeout', `no prompt within ${timeoutMs} ms${command ? ` after "${command.text}"` : ''}`, { detail: { tail: (done + cleanTerminalText(partial)).slice(-200) } }));
      }, timeoutMs);

      const onChunk = (chunk: string) => {
        clearTimeout(settleTimer);
        partial += chunk;
        const nl = partial.lastIndexOf('\n');
        if (nl >= 0) {
          done += cleanTerminalText(partial.slice(0, nl + 1));
          partial = partial.slice(nl + 1);
        }
        if (done.length + partial.length > this.opts.max_output_bytes) {
          this.channel.write('\x03');
          finish(new DriverError('resource_exhausted', `output exceeded ${this.opts.max_output_bytes} bytes`, { retryable: false }));
          return;
        }
        scan();
      };

      const scan = (): void => {
        const line = cleanTerminalText(partial);

        for (const p of this.dialect.pagers) {
          if (endsWith(line, p.pattern)) {
            partial = ''; // drop the pager text; the next page follows
            this.channel.write(p.answer);
            return;
          }
        }
        for (const a of this.dialect.auto_answers) {
          if (endsWith(line, a.pattern)) {
            partial = '';
            this.channel.write(a.answer);
            return;
          }
        }
        for (const c of this.dialect.confirmations) {
          const m = endsWith(line, c.pattern);
          if (m && !confirmed) {
            confirmed = true;
            const consent = options.confirm === 'yes';
            this.channel.write((consent ? c.yes : c.no) + this.opts.line_ending);
            partial = '';
            if (!consent) {
              // Keep reading until the prompt returns, then fail.
              pendingRefusal = new DriverError('command_rejected', `device asked for confirmation and none was given: "${m[0].trim()}"`, { retryable: false });
            }
            return;
          }
        }
        const text = done.slice(-1024) + line;
        for (const p of this.dialect.prompts) {
          const m = endsWith(text, p.pattern);
          if (m) {
            const complete = () => {
              const cls = typeof p.mode === 'function' ? p.mode(m) : p.mode;
              // Keep a more precise logical mode if the prompt class still agrees with it.
              if (this.classify(this.mode) !== cls) this.mode = cls;
              if (pendingRefusal) {
                finish(pendingRefusal);
                return;
              }
              const all = done + line;
              const out = stripEcho(all.slice(0, all.length - m[0].length), command?.text);
              const err = this.dialect.errors.find((e) => e.test(out));
              if (err && command) {
                finish(new DriverError('command_rejected', `device rejected "${command.text}"`, { retryable: false, detail: { output: out.slice(0, 2000) } }));
                return;
              }
              finish(null, out);
            };
            if (this.opts.prompt_settle_ms <= 0) complete();
            else settleTimer = setTimeout(complete, this.opts.prompt_settle_ms);
            return;
          }
        }
      };
      const unsubscribe = this.channel.onData(onChunk);
      const unsubscribeClose = this.channel.onClose((reason) =>
        finish(new DriverError('device_unreachable', `session closed: ${reason?.message ?? 'eof'}`)),
      );
      if (command) this.channel.write(command.text + this.opts.line_ending);
      else this.channel.write(this.opts.line_ending);
    });
  }

}

/** Drops the echoed command line and leading/trailing blank lines. */
export function stripEcho(body: string, command: string | undefined): string {
  const lines = body.split('\n');
  if (command !== undefined) {
    const idx = lines.findIndex((l) => l.trimEnd().endsWith(command));
    if (idx >= 0 && idx < 3) lines.splice(0, idx + 1);
  }
  while (lines.length && lines[0]!.trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1]!.trim() === '') lines.pop();
  return lines.join('\n');
}
