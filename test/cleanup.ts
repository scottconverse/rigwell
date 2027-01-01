// Interrupted test runs skip afterAll, which leaves Playwright's Electron and Chromium children running.
// Install synchronous exit cleanup plus a detached watchdog for runs that are force-killed.
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";

let cleaned = false;
let watchdog: ReturnType<typeof spawn> | undefined;
/** Processes started before the test run are not ours; browsers started after it are, even after their parent dies. */
export const TEST_STARTED_AT = Date.now() - Math.ceil(process.uptime() * 1000);
const TEST_BROWSER_ROOTS = () => [
  join(import.meta.dir, "..", "desktop", "node_modules", "electron", "dist"),
  process.env.PLAYWRIGHT_BROWSERS_PATH,
].filter((root): root is string => !!root);

export interface ProcessRow {
  pid: number;
  ppid: number;
  commandLine?: string;
  executablePath?: string;
  createdAtMs?: number;
}

/** Collect every descendant PID of `root` in reverse BFS order, excluding `exclude`. */
export function collectDescendantPids(rows: ProcessRow[], root: number, exclude = process.pid): number[] {
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  const seen = new Set<number>();
  const queue = [root];
  while (queue.length) {
    const current = queue.shift()!;
    for (const child of children.get(current) ?? []) {
      if (child === exclude || seen.has(child)) continue;
      seen.add(child);
      queue.push(child);
    }
  }
  return [...seen].reverse();
}

function matchesBrowserRoot(row: ProcessRow, roots: string[], platform: NodeJS.Platform): boolean {
  const win = platform === "win32";
  if (row.executablePath) {
    const exe = win ? row.executablePath.toLowerCase() : row.executablePath;
    if (roots.some((r) => exe.startsWith(win ? r.toLowerCase() : r))) return true;
  }
  const cmd = row.commandLine ?? "";
  if (!cmd) return false;
  const hay = win ? cmd.toLowerCase() : cmd;
  return roots.some((r) => {
    const needle = win ? r.toLowerCase() : r;
    return hay.startsWith(needle) || hay.startsWith(`"${needle}`);
  });
}

/**
 * True only when a browser process under `roots` belongs to this test run (via `marker`)
 * or is a reparented/parentless orphan created at or after `cutoff`. Live browsers owned
 * by another concurrent test runner are never matched.
 */
export function isOwnedBrowserOrphan(
  row: ProcessRow,
  opts: { roots: string[]; livePids: Set<number>; cutoff?: number; marker?: string; platform?: NodeJS.Platform },
): boolean {
  const platform = opts.platform ?? process.platform;
  if (!matchesBrowserRoot(row, opts.roots, platform)) return false;
  const win = platform === "win32";
  if (opts.marker && row.commandLine) {
    const cmd = win ? row.commandLine.toLowerCase() : row.commandLine;
    const needle = win ? opts.marker.toLowerCase() : opts.marker;
    if (cmd.includes(needle)) return true;
  }
  if (opts.cutoff !== undefined && row.createdAtMs !== undefined && row.createdAtMs < opts.cutoff) return false;
  const orphaned = platform === "win32" ? !opts.livePids.has(row.ppid) : row.ppid === 1 || !opts.livePids.has(row.ppid);
  return orphaned;
}

/** Kill every descendant of `root` except `exclude` (the caller), plus orphaned test browsers owned by this run. */
export function killDescendantsOf(
  root: number,
  exclude = process.pid,
  cutoff = TEST_STARTED_AT,
  marker = process.env.RIGWELL_TEST_HOME_MARKER ?? "",
): void {
  const roots = TEST_BROWSER_ROOTS();
  if (process.platform === "win32") {
    const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;
    const script = `
$ErrorActionPreference = "SilentlyContinue"
$root = ${root}
$exclude = ${exclude}
$cutoff = [datetime]::Parse(${quote(new Date(cutoff).toISOString())}).ToUniversalTime()
$marker = ${quote(marker)}
$roots = @(${roots.map(quote).join(",")})
$all = Get-CimInstance Win32_Process
$children = @{}
$livePids = New-Object System.Collections.Generic.HashSet[int]
foreach ($p in $all) {
  $null = $livePids.Add([int]$p.ProcessId)
  $parent = [int]$p.ParentProcessId
  if (-not $children.ContainsKey($parent)) { $children[$parent] = New-Object System.Collections.Generic.List[int] }
  $children[$parent].Add([int]$p.ProcessId)
}
$queue = New-Object System.Collections.Generic.Queue[int]
$seen = New-Object System.Collections.Generic.HashSet[int]
$queue.Enqueue($root)
while ($queue.Count -gt 0) {
  $id = $queue.Dequeue()
  if ($children.ContainsKey($id)) {
    foreach ($c in $children[$id]) {
      if ([int]$c -eq $PID -or [int]$c -eq $exclude) { continue }
      if ($seen.Add([int]$c)) { $queue.Enqueue([int]$c) }
    }
  }
}
$ids = @($seen)
[array]::Reverse($ids)
foreach ($id in $ids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
foreach ($p in $all) {
  if ([int]$p.ProcessId -eq $PID -or [int]$p.ProcessId -eq $exclude) { continue }
  if (-not $p.ExecutablePath) { continue }
  $isBrowser = $false
  foreach ($r in $roots) {
    if ($p.ExecutablePath.StartsWith($r, [System.StringComparison]::OrdinalIgnoreCase)) { $isBrowser = $true; break }
  }
  if (-not $isBrowser) { continue }
  $ownsByMarker = $marker -and $p.CommandLine -and ($p.CommandLine.IndexOf($marker, [System.StringComparison]::OrdinalIgnoreCase) -ge 0)
  $isOrphan = (-not $livePids.Contains([int]$p.ParentProcessId)) -and $p.CreationDate -and ($p.CreationDate.ToUniversalTime() -ge $cutoff)
  if ($ownsByMarker -or $isOrphan) {
    Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue
  }
}
`;
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { stdio: "ignore", timeout: 15_000, windowsHide: true });
    return;
  }
  const ps = spawnSync("ps", ["-ww", "-eo", "pid=,ppid=,args="], { encoding: "utf8", timeout: 5_000 });
  if (ps.status !== 0) return;
  const rows: ProcessRow[] = [];
  const livePids = new Set<number>();
  for (const line of ps.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]), ppid = Number(match[2]), commandLine = match[3];
    rows.push({ pid, ppid, commandLine });
    livePids.add(pid);
  }
  const descendants = collectDescendantPids(rows, root, exclude);
  const orphans = rows
    .filter((row) => row.pid !== exclude && isOwnedBrowserOrphan(row, { roots, livePids, cutoff, marker, platform: process.platform }))
    .map((row) => row.pid);
  for (const id of [...new Set([...descendants, ...orphans])]) {
    if (id === exclude) continue;
    try { process.kill(id, "SIGKILL"); } catch {}
  }
}

/** Runs cleanup once. Safe to call from exit, signal and test teardown paths. */
export function cleanupTestProcesses(): void {
  if (cleaned) return;
  cleaned = true;
  watchdog?.kill();
  try { killDescendantsOf(process.pid); } catch {}
}

/** A force-killed test process cannot run exit handlers; this watcher cleans up after it. */
export function startTestProcessWatchdog(): void {
  if (watchdog || process.env.RIGWELL_TEST_WATCHDOG === "0") return;
  const marker = process.env.RIGWELL_TEST_HOME_MARKER ?? "";
  watchdog = spawn(process.execPath, [join(import.meta.dir, "cleanup-watchdog.ts"), String(process.pid), String(TEST_STARTED_AT), marker], { detached: true, stdio: "ignore", windowsHide: true });
  watchdog.unref();
}

export function installTestProcessCleanup(): void {
  process.on("exit", cleanupTestProcesses);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      cleanupTestProcesses();
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") throw error;
    });
  }
}
