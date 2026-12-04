// Detects relocated/moved contiguous code blocks (>=3 non-trivial lines, normalized whitespace)
// across deleted and added hunks in a review snapshot or unified diff.
import { diffLines, type DiffLine } from "./local.ts";

export type MoveClassification = "exact" | "edited";

export interface MovedCodeBlock {
  moveGroupId: string;
  classification: MoveClassification;
  fromFile: string;
  fromLine: number;
  fromEndLine: number;
  toFile: string;
  toLine: number;
  toEndLine: number;
  lineCount: number;
  similarity: number;
}

export interface MovedLineAnnotation {
  moveGroupId: string;
  classification: MoveClassification;
  role: "source" | "destination";
  peerFile: string;
  peerLine: number;
}

export interface MovedCodeResult {
  blocks: MovedCodeBlock[];
  /** Lookup key: `${path}:old:${line}` or `${path}:new:${line}` */
  annotations: Record<string, MovedLineAnnotation>;
  movedLinesCount: number;
}

export interface DetectMovedCodeOptions {
  /** Minimum number of non-trivial lines required for a moved block. Default 3. */
  minLines?: number;
  /** Minimum similarity ratio (0..1) for edited moves. Default 0.65. */
  minEditedSimilarity?: number;
}

export interface DiffFileInput {
  path: string;
  oldPath?: string;
  lines: DiffLine[];
}

interface IndexedLine {
  lineNumber: number;
  raw: string;
  norm: string;
  nonTrivial: boolean;
}

interface LineRun {
  id: number;
  file: string;
  hunkIndex: number;
  /** Runs within the same contiguous change block (removed immediately followed by added) share a changeGroup. */
  changeGroup: number;
  lines: IndexedLine[];
}

export function normalizeCodeLine(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

export function isNonTrivialCodeLine(text: string): boolean {
  const norm = normalizeCodeLine(text);
  return norm.length >= 2 && /[a-zA-Z0-9]/.test(norm);
}

export function movedAnnotationKey(file: string, side: "old" | "new", line: number): string {
  return `${file}:${side}:${line}`;
}

function extractRuns(files: DiffFileInput[]): { removed: LineRun[]; added: LineRun[] } {
  const removed: LineRun[] = [];
  const added: LineRun[] = [];
  let runId = 0;

  for (const file of files) {
    const oldFile = file.oldPath ?? file.path;
    const newFile = file.path;
    let hunkIndex = 0;
    let changeGroup = 0;
    const lines = file.lines;

    for (let i = 0; i < lines.length;) {
      const cur = lines[i]!;
      if (cur.kind === "hunk") {
        hunkIndex++;
        changeGroup++;
        i++;
        continue;
      }
      if (cur.kind === "context") {
        changeGroup++;
        i++;
        continue;
      }

      const group = ++changeGroup;
      const remLines: IndexedLine[] = [];
      const addLines: IndexedLine[] = [];

      while (i < lines.length && lines[i]!.kind === "removed") {
        const l = lines[i++]!;
        if (l.oldLine !== undefined) {
          const norm = normalizeCodeLine(l.text);
          remLines.push({ lineNumber: l.oldLine, raw: l.text, norm, nonTrivial: isNonTrivialCodeLine(l.text) });
        }
      }
      while (i < lines.length && lines[i]!.kind === "added") {
        const l = lines[i++]!;
        if (l.newLine !== undefined) {
          const norm = normalizeCodeLine(l.text);
          addLines.push({ lineNumber: l.newLine, raw: l.text, norm, nonTrivial: isNonTrivialCodeLine(l.text) });
        }
      }

      if (remLines.length > 0) {
        removed.push({ id: runId++, file: oldFile, hunkIndex, changeGroup: group, lines: remLines });
      }
      if (addLines.length > 0) {
        added.push({ id: runId++, file: newFile, hunkIndex, changeGroup: group, lines: addLines });
      }
    }
  }

  return { removed, added };
}

function isSameInPlaceEdit(rem: LineRun, add: LineRun): boolean {
  return rem.file === add.file && rem.hunkIndex === add.hunkIndex && rem.changeGroup === add.changeGroup;
}

interface ExactCandidate {
  remRunIdx: number;
  remStart: number;
  addRunIdx: number;
  addStart: number;
  length: number;
  nonTrivialCount: number;
}

function trimSpan(lines: IndexedLine[], start: number, len: number): { offset: number; length: number } {
  let left = 0;
  let right = len - 1;
  while (left <= right && !lines[start + left]!.norm) left++;
  while (right >= left && !lines[start + right]!.norm) right--;
  return { offset: left, length: right >= left ? right - left + 1 : 0 };
}

function countNonTrivial(lines: IndexedLine[], start: number, len: number): number {
  let count = 0;
  for (let i = start; i < start + len; i++) {
    if (lines[i]!.nonTrivial) count++;
  }
  return count;
}

function lcsNonTrivialMatches(a: IndexedLine[], b: IndexedLine[]): number {
  const aNt = a.filter((l) => l.nonTrivial).map((l) => l.norm);
  const bNt = b.filter((l) => l.nonTrivial).map((l) => l.norm);
  const m = aNt.length;
  const n = bNt.length;
  if (m === 0 || n === 0) return 0;
  // Cap DP size to avoid quadratic blowup on huge generated files
  if (m * n > 250_000) {
    const bCounts = new Map<string, number>();
    for (const s of bNt) bCounts.set(s, (bCounts.get(s) ?? 0) + 1);
    let overlap = 0;
    for (const s of aNt) {
      const c = bCounts.get(s) ?? 0;
      if (c > 0) {
        overlap++;
        bCounts.set(s, c - 1);
      }
    }
    return overlap;
  }
  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    const ai = aNt[i - 1]!;
    for (let j = 1; j <= n; j++) {
      if (ai === bNt[j - 1]) curr[j] = prev[j - 1]! + 1;
      else curr[j] = prev[j]! >= curr[j - 1]! ? prev[j]! : curr[j - 1]!;
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
    curr.fill(0);
  }
  return prev[n]!;
}

interface UnclaimedChunk {
  runIdx: number;
  start: number;
  length: number;
  lines: IndexedLine[];
  nonTrivialCount: number;
}

function unclaimedChunks(runs: LineRun[], claimed: boolean[][], minLines: number): UnclaimedChunk[] {
  const chunks: UnclaimedChunk[] = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r]!;
    const mask = claimed[r]!;
    let i = 0;
    while (i < run.lines.length) {
      while (i < run.lines.length && mask[i]) i++;
      const start = i;
      while (i < run.lines.length && !mask[i]) i++;
      const rawLen = i - start;
      if (rawLen === 0) continue;
      const trimmed = trimSpan(run.lines, start, rawLen);
      if (trimmed.length === 0) continue;
      const segStart = start + trimmed.offset;
      const nt = countNonTrivial(run.lines, segStart, trimmed.length);
      if (nt >= minLines) {
        chunks.push({
          runIdx: r,
          start: segStart,
          length: trimmed.length,
          lines: run.lines.slice(segStart, segStart + trimmed.length),
          nonTrivialCount: nt,
        });
      }
    }
  }
  return chunks;
}

/** Detect moved/relocated code blocks across removed and added diff lines. */
export function detectMovedCode(
  files: DiffFileInput[],
  opts: DetectMovedCodeOptions = {},
): MovedCodeResult {
  const minLines = Math.max(1, opts.minLines ?? 3);
  const minEditedSimilarity = opts.minEditedSimilarity ?? 0.65;
  const { removed, added } = extractRuns(files);
  if (removed.length === 0 || added.length === 0) {
    return { blocks: [], annotations: {}, movedLinesCount: 0 };
  }

  const remClaimed = removed.map((r) => new Array<boolean>(r.lines.length).fill(false));
  const addClaimed = added.map((a) => new Array<boolean>(a.lines.length).fill(false));

  // Pass 1: Exact contiguous normalized-whitespace matches
  const exactCandidates: ExactCandidate[] = [];
  for (let r = 0; r < removed.length; r++) {
    const remRun = removed[r]!;
    for (let a = 0; a < added.length; a++) {
      const addRun = added[a]!;
      if (isSameInPlaceEdit(remRun, addRun)) continue;

      const m = remRun.lines.length;
      const n = addRun.lines.length;
      // Diagonal scan to find maximal contiguous normalized matches
      for (let i = 0; i < m; i++) {
        for (let j = 0; j < n; j++) {
          if (remRun.lines[i]!.norm !== addRun.lines[j]!.norm) continue;
          if (i > 0 && j > 0 && remRun.lines[i - 1]!.norm === addRun.lines[j - 1]!.norm) continue;
          let len = 0;
          while (i + len < m && j + len < n && remRun.lines[i + len]!.norm === addRun.lines[j + len]!.norm) {
            len++;
          }
          const trimmed = trimSpan(remRun.lines, i, len);
          if (trimmed.length === 0) continue;
          const nt = countNonTrivial(remRun.lines, i + trimmed.offset, trimmed.length);
          if (nt >= minLines) {
            exactCandidates.push({
              remRunIdx: r,
              remStart: i + trimmed.offset,
              addRunIdx: a,
              addStart: j + trimmed.offset,
              length: trimmed.length,
              nonTrivialCount: nt,
            });
          }
        }
      }
    }
  }

  exactCandidates.sort(
    (x, y) =>
      y.nonTrivialCount - x.nonTrivialCount ||
      y.length - x.length ||
      x.remRunIdx - y.remRunIdx ||
      x.remStart - y.remStart,
  );

  interface RawBlock {
    classification: MoveClassification;
    remRunIdx: number;
    remStart: number;
    remLen: number;
    addRunIdx: number;
    addStart: number;
    addLen: number;
    similarity: number;
  }

  const rawBlocks: RawBlock[] = [];

  for (const cand of exactCandidates) {
    const rMask = remClaimed[cand.remRunIdx]!;
    const aMask = addClaimed[cand.addRunIdx]!;
    let overlap = false;
    for (let k = 0; k < cand.length; k++) {
      if (rMask[cand.remStart + k] || aMask[cand.addStart + k]) {
        overlap = true;
        break;
      }
    }
    if (overlap) continue;
    for (let k = 0; k < cand.length; k++) {
      rMask[cand.remStart + k] = true;
      aMask[cand.addStart + k] = true;
    }
    rawBlocks.push({
      classification: "exact",
      remRunIdx: cand.remRunIdx,
      remStart: cand.remStart,
      remLen: cand.length,
      addRunIdx: cand.addRunIdx,
      addStart: cand.addStart,
      addLen: cand.length,
      similarity: 1,
    });
  }

  // Pass 2: Edited move detection on remaining unclaimed chunks
  const remChunks = unclaimedChunks(removed, remClaimed, minLines);
  const addChunks = unclaimedChunks(added, addClaimed, minLines);

  interface EditedCandidate {
    remChunkIdx: number;
    addChunkIdx: number;
    matchedNt: number;
    similarity: number;
  }
  const editedCandidates: EditedCandidate[] = [];

  for (let rc = 0; rc < remChunks.length; rc++) {
    const rChunk = remChunks[rc]!;
    const remRun = removed[rChunk.runIdx]!;
    for (let ac = 0; ac < addChunks.length; ac++) {
      const aChunk = addChunks[ac]!;
      const addRun = added[aChunk.runIdx]!;
      if (isSameInPlaceEdit(remRun, addRun)) continue;

      const matchedNt = lcsNonTrivialMatches(rChunk.lines, aChunk.lines);
      if (matchedNt < minLines) continue;
      const similarity = (2 * matchedNt) / (rChunk.nonTrivialCount + aChunk.nonTrivialCount);
      if (similarity >= minEditedSimilarity) {
        editedCandidates.push({
          remChunkIdx: rc,
          addChunkIdx: ac,
          matchedNt,
          similarity,
        });
      }
    }
  }

  editedCandidates.sort(
    (x, y) =>
      y.similarity - x.similarity ||
      y.matchedNt - x.matchedNt ||
      x.remChunkIdx - y.remChunkIdx,
  );

  const usedRemChunk = new Set<number>();
  const usedAddChunk = new Set<number>();

  for (const cand of editedCandidates) {
    if (usedRemChunk.has(cand.remChunkIdx) || usedAddChunk.has(cand.addChunkIdx)) continue;
    usedRemChunk.add(cand.remChunkIdx);
    usedAddChunk.add(cand.addChunkIdx);
    const rChunk = remChunks[cand.remChunkIdx]!;
    const aChunk = addChunks[cand.addChunkIdx]!;
    for (let k = 0; k < rChunk.length; k++) remClaimed[rChunk.runIdx]![rChunk.start + k] = true;
    for (let k = 0; k < aChunk.length; k++) addClaimed[aChunk.runIdx]![aChunk.start + k] = true;

    const exactSame =
      rChunk.length === aChunk.length &&
      rChunk.lines.every((l, idx) => l.norm === aChunk.lines[idx]!.norm);

    rawBlocks.push({
      classification: exactSame ? "exact" : "edited",
      remRunIdx: rChunk.runIdx,
      remStart: rChunk.start,
      remLen: rChunk.length,
      addRunIdx: aChunk.runIdx,
      addStart: aChunk.start,
      addLen: aChunk.length,
      similarity: exactSame ? 1 : Number(cand.similarity.toFixed(2)),
    });
  }

  // Sort deterministically by source file and line
  rawBlocks.sort((x, y) => {
    const rx = removed[x.remRunIdx]!;
    const ry = removed[y.remRunIdx]!;
    const fileCmp = rx.file.localeCompare(ry.file);
    if (fileCmp !== 0) return fileCmp;
    return rx.lines[x.remStart]!.lineNumber - ry.lines[y.remStart]!.lineNumber;
  });

  const blocks: MovedCodeBlock[] = [];
  const annotations: Record<string, MovedLineAnnotation> = {};
  let movedLinesCount = 0;

  rawBlocks.forEach((rb, index) => {
    const moveGroupId = `move-${index + 1}`;
    const remRun = removed[rb.remRunIdx]!;
    const addRun = added[rb.addRunIdx]!;
    const fromLine = remRun.lines[rb.remStart]!.lineNumber;
    const fromEndLine = remRun.lines[rb.remStart + rb.remLen - 1]!.lineNumber;
    const toLine = addRun.lines[rb.addStart]!.lineNumber;
    const toEndLine = addRun.lines[rb.addStart + rb.addLen - 1]!.lineNumber;
    const lineCount = Math.min(rb.remLen, rb.addLen);
    movedLinesCount += lineCount;

    blocks.push({
      moveGroupId,
      classification: rb.classification,
      fromFile: remRun.file,
      fromLine,
      fromEndLine,
      toFile: addRun.file,
      toLine,
      toEndLine,
      lineCount,
      similarity: rb.similarity,
    });

    for (let k = 0; k < rb.remLen; k++) {
      const srcLine = remRun.lines[rb.remStart + k]!.lineNumber;
      const dstLine = addRun.lines[rb.addStart + Math.min(k, rb.addLen - 1)]!.lineNumber;
      annotations[movedAnnotationKey(remRun.file, "old", srcLine)] = {
        moveGroupId,
        classification: rb.classification,
        role: "source",
        peerFile: addRun.file,
        peerLine: dstLine,
      };
    }

    for (let k = 0; k < rb.addLen; k++) {
      const dstLine = addRun.lines[rb.addStart + k]!.lineNumber;
      const srcLine = remRun.lines[rb.remStart + Math.min(k, rb.remLen - 1)]!.lineNumber;
      annotations[movedAnnotationKey(addRun.file, "new", dstLine)] = {
        moveGroupId,
        classification: rb.classification,
        role: "destination",
        peerFile: remRun.file,
        peerLine: srcLine,
      };
    }
  });

  return { blocks, annotations, movedLinesCount };
}

/** Parse a multi-file unified diff string into DiffFileInput records. */
export function parseUnifiedDiff(unifiedDiff: string): DiffFileInput[] {
  const lines = unifiedDiff.replace(/\r\n/g, "\n").split("\n");
  const files: DiffFileInput[] = [];
  let curOld: string | undefined;
  let curNew: string | undefined;
  let curPatch: string[] = [];

  const flush = () => {
    if (!curNew && !curOld) return;
    const path = curNew && curNew !== "/dev/null" ? curNew : curOld!;
    const oldPath = curOld && curOld !== "/dev/null" && curOld !== path ? curOld : undefined;
    const parsed = diffLines(curPatch.join("\n"));
    if (parsed.length > 0) {
      files.push({ path, ...(oldPath ? { oldPath } : {}), lines: parsed });
    }
    curOld = undefined;
    curNew = undefined;
    curPatch = [];
  };

  const stripPrefix = (raw: string) => {
    const token = raw.trim().split("\t")[0]!.trim();
    if (token === "/dev/null") return token;
    return token.replace(/^[ab]\//, "");
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      continue;
    }
    if (line.startsWith("--- ")) {
      if (curPatch.length > 0) flush();
      curOld = stripPrefix(line.slice(4));
      continue;
    }
    if (line.startsWith("+++ ")) {
      curNew = stripPrefix(line.slice(4));
      continue;
    }
    if (curOld !== undefined || curNew !== undefined) {
      curPatch.push(line);
    }
  }
  flush();
  return files;
}

/** Convenience wrapper that parses a unified diff string and detects moved code blocks. */
export function detectMovedCodeFromDiff(
  unifiedDiff: string,
  opts: DetectMovedCodeOptions = {},
): MovedCodeResult {
  return detectMovedCode(parseUnifiedDiff(unifiedDiff), opts);
}
