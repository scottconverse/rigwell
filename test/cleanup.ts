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

/** Kill every descendant of `root` except `exclude` (the caller) and its own process tree. */
export function killDescendantsOf(root: number, exclude = process.pid, cutoff = TEST_STARTED_AT): void {
  const roots = TEST_BROWSER_ROOTS();
  if (process.platform === "win32") {
    const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;
    const script = `
$ErrorActionPreference = "SilentlyContinue"
$root = ${root}
$exclude = ${exclude}
$cutoff = [datetime]::Parse(${quote(new Date(cutoff).toISOString())}).ToUniversalTime()
$roots = @(${roots.map(quote).join(",")})
$all = Get-CimInstance Win32_Process
$children = @{}
foreach ($p in $all) {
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
  if (-not $p.ExecutablePath -or -not $p.CreationDate) { continue }
  if ($p.CreationDate.ToUniversalTime() -lt $cutoff) { continue }
  foreach ($r in $roots) {
    if ($p.ExecutablePath.StartsWith($r, [System.StringComparison]::OrdinalIgnoreCase)) {
      Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue
      break
    }
  }
}
`;
    spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { stdio: "ignore", timeout: 15_000, windowsHide: true });
    return;
  }
  const ps = spawnSync("ps", ["-ww", "-eo", "pid=,ppid=,args="], { encoding: "utf8", timeout: 5_000 });
  if (ps.status !== 0) return;
  const children = new Map<number, number[]>();
  const browsers: number[] = [];
  for (const line of ps.stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    const child = Number(match[1]), parent = Number(match[2]), args = match[3];
    if (roots.some((r) => args.startsWith(r) || args.startsWith(`"${r}`))) browsers.push(child);
    const list = children.get(parent) ?? [];
    list.push(child);
    children.set(parent, list);
  }
  const ids: number[] = [], queue = [root];
  while (queue.length) for (const child of children.get(queue.shift()!) ?? []) {
    if (child === exclude) continue;
    ids.push(child);
    queue.push(child);
  }
  for (const id of [...new Set([...ids, ...browsers])].reverse()) {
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
  watchdog = spawn(process.execPath, [join(import.meta.dir, "cleanup-watchdog.ts"), String(process.pid), String(TEST_STARTED_AT)], { detached: true, stdio: "ignore", windowsHide: true });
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
