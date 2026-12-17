/**
 * Line diff for configuration snapshots: Myers' O(ND) algorithm after
 * trimming the common prefix and suffix, rendered as a unified diff with
 * three lines of context. Very different texts (more than MAX_D edits) fall
 * back to a "replace everything" script, which is still a correct diff.
 */
export type Op = { t: ' ' | '-' | '+'; line: string };

const MAX_D = 4000;

function myers(a: readonly string[], b: readonly string[]): Op[] | null {
  const n = a.length, m = b.length, max = n + m, off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= Math.min(max, MAX_D); d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(a, b, trace, d, off);
    }
  }
  return null;
}

function backtrack(a: readonly string[], b: readonly string[], trace: Int32Array[], dEnd: number, off: number): Op[] {
  const ops: Op[] = [];
  let x = a.length, y = b.length;
  for (let d = dEnd; d > 0; d--) {
    const v = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? k + 1 : k - 1;
    const px = v[off + prevK]!, py = px - prevK;
    while (x > px && y > py) ops.push({ t: ' ', line: a[--x]! }), y--;
    if (x === px) ops.push({ t: '+', line: b[--y]! });
    else ops.push({ t: '-', line: a[--x]! });
  }
  while (x > 0 && y > 0) ops.push({ t: ' ', line: a[--x]! }), y--;
  return ops.reverse();
}

export function diffLines(a: readonly string[], b: readonly string[]): Op[] {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const am = a.slice(pre, a.length - suf), bm = b.slice(pre, b.length - suf);
  const mid = myers(am, bm) ?? [...am.map((line) => ({ t: '-' as const, line })), ...bm.map((line) => ({ t: '+' as const, line }))];
  return [...a.slice(0, pre).map((line) => ({ t: ' ' as const, line })), ...mid, ...a.slice(a.length - suf).map((line) => ({ t: ' ' as const, line }))];
}

export interface DiffResult { added_lines: number; removed_lines: number; unified_diff: string; sections: string[] }

/** Unified diff; `sections` names the configuration sections (Huawei "[vlan-config]" style headers) that changed. */
export function unifiedDiff(a: string, b: string, labels: [string, string] = ['a', 'b'], context = 3): DiffResult {
  const al = a.split('\n'), bl = b.split('\n');
  const ops = diffLines(al, bl);
  let added = 0, removed = 0;
  const sections = new Set<string>();
  let section = '';
  for (const o of ops) {
    const h = /^\[([^\]]+)\]$/.exec(o.line);
    if (h) section = h[1]!;
    if (o.t !== ' ') { if (o.t === '+') added++; else removed++; if (section) sections.add(section); }
  }
  const out: string[] = [`--- ${labels[0]}`, `+++ ${labels[1]}`];
  // Hunks: runs of changes with up to `context` unchanged lines around them.
  let i = 0;
  const posA = [0], posB = [0];
  for (const o of ops) { posA.push(posA.at(-1)! + (o.t !== '+' ? 1 : 0)); posB.push(posB.at(-1)! + (o.t !== '-' ? 1 : 0)); }
  while (i < ops.length) {
    if (ops[i]!.t === ' ') { i++; continue; }
    const start = Math.max(0, i - context);
    let end = i;
    for (;;) {
      while (end < ops.length && ops[end]!.t !== ' ') end++;
      let gap = end;
      while (gap < ops.length && ops[gap]!.t === ' ') gap++;
      if (gap < ops.length && gap - end <= 2 * context) { end = gap; continue; }
      end = Math.min(ops.length, end + context);
      break;
    }
    const slice = ops.slice(start, end);
    const aLen = slice.filter((o) => o.t !== '+').length, bLen = slice.filter((o) => o.t !== '-').length;
    out.push(`@@ -${aLen ? posA[start]! + 1 : posA[start]!},${aLen} +${bLen ? posB[start]! + 1 : posB[start]!},${bLen} @@`);
    for (const o of slice) out.push(o.t + o.line);
    i = end;
  }
  return { added_lines: added, removed_lines: removed, unified_diff: added || removed ? out.join('\n') + '\n' : '', sections: [...sections] };
}
