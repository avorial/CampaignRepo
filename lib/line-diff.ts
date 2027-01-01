export type DiffRow = { left?: string; right?: string; same: boolean };
export type DiffBlock = DiffRow | { skipped: number };

const MAX_CELLS = 4_000_000;

/** Compare two texts line by line. Differing lines are paired up so they can sit side by side. */
export function diffLines(leftText: string, rightText: string): DiffRow[] {
  const left = leftText.replace(/\r\n/g, "\n").split("\n");
  const right = rightText.replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let end = 0;
  while (end < left.length - start && end < right.length - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end++;
  const a = left.slice(start, left.length - end);
  const b = right.slice(start, right.length - end);

  const rows: DiffRow[] = left.slice(0, start).map((line) => ({ left: line, right: line, same: true }));
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ left: removed[i], right: added[i], same: false });
    removed = [];
    added = [];
  };
  if (a.length * b.length > MAX_CELLS) {
    // Too large to align. Showing everything as changed is still correct.
    removed = a;
    added = b;
  } else {
    const width = b.length + 1;
    const common = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < a.length || j < b.length;) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        flush();
        rows.push({ left: a[i++], right: b[j++], same: true });
      } else if (j >= b.length || (i < a.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) removed.push(a[i++]);
      else added.push(b[j++]);
    }
  }
  flush();
  return [...rows, ...left.slice(left.length - end).map((line) => ({ left: line, right: line, same: true }))];
}

/** Keep a few unchanged lines around each change and count the rest. */
export function collapseUnchanged(rows: DiffRow[], context = 3): DiffBlock[] {
  const near = rows.map((_, index) => rows.slice(Math.max(0, index - context), index + context + 1).some((row) => !row.same));
  const blocks: DiffBlock[] = [];
  rows.forEach((row, index) => {
    const last = blocks.at(-1);
    if (near[index]) blocks.push(row);
    else if (last && "skipped" in last) last.skipped++;
    else blocks.push({ skipped: 1 });
  });
  return blocks;
}
