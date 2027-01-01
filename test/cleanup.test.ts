import { expect, test } from "bun:test";
import { collectDescendantPids, isOwnedBrowserOrphan, type ProcessRow } from "./cleanup.ts";

test("collectDescendantPids returns nested descendants bottom-up and skips exclude", () => {
  const rows: ProcessRow[] = [
    { pid: 100, ppid: 1 },
    { pid: 110, ppid: 100 },
    { pid: 120, ppid: 110 },
    { pid: 130, ppid: 100 },
    { pid: 999, ppid: 50 },
  ];
  expect(collectDescendantPids(rows, 100, 130)).toEqual([120, 110]);
});

test("isOwnedBrowserOrphan spares live sibling browsers and reaps owned or orphaned ones (POSIX)", () => {
  const roots = ["/opt/ms-playwright"];
  const marker = "/tmp/rigwell-test-user-home-abc";
  const livePids = new Set([1, 500, 501, 600, 601, 700]);

  const liveSibling: ProcessRow = {
    pid: 601,
    ppid: 600,
    commandLine: "/opt/ms-playwright/chromium/chrome --user-data-dir=/tmp/rigwell-test-user-home-other",
  };
  const ownedLive: ProcessRow = {
    pid: 501,
    ppid: 500,
    commandLine: `/opt/ms-playwright/chromium/chrome --user-data-dir=${marker}/profile`,
  };
  const reparentedOrphan: ProcessRow = {
    pid: 700,
    ppid: 1,
    commandLine: "/opt/ms-playwright/chromium/chrome --type=renderer",
  };
  const unrelated: ProcessRow = {
    pid: 701,
    ppid: 1,
    commandLine: "/usr/bin/node server.js",
  };

  expect(isOwnedBrowserOrphan(liveSibling, { roots, livePids, marker, platform: "linux" })).toBe(false);
  expect(isOwnedBrowserOrphan(ownedLive, { roots, livePids, marker, platform: "linux" })).toBe(true);
  expect(isOwnedBrowserOrphan(reparentedOrphan, { roots, livePids, marker, platform: "linux" })).toBe(true);
  expect(isOwnedBrowserOrphan(unrelated, { roots, livePids, marker, platform: "linux" })).toBe(false);
});

test("isOwnedBrowserOrphan respects parent liveness, cutoff, and case-insensitive marker (Windows)", () => {
  const roots = ["C:\\repo\\desktop\\node_modules\\electron\\dist"];
  const marker = "C:\\Users\\test\\Temp\\rigwell-test-user-home-xyz";
  const cutoff = 1_000_000;
  const livePids = new Set([200, 201, 300, 400]);

  const liveOtherRunner: ProcessRow = {
    pid: 201,
    ppid: 200,
    executablePath: "c:\\repo\\desktop\\node_modules\\electron\\dist\\electron.exe",
    commandLine: "electron.exe --user-data-dir=C:\\Users\\test\\Temp\\other-run",
    createdAtMs: cutoff + 100,
  };
  const staleOrphanBeforeCutoff: ProcessRow = {
    pid: 300,
    ppid: 9999,
    executablePath: "C:\\repo\\desktop\\node_modules\\electron\\dist\\electron.exe",
    commandLine: "electron.exe",
    createdAtMs: cutoff - 100,
  };
  const newOrphanAfterCutoff: ProcessRow = {
    pid: 400,
    ppid: 9999,
    executablePath: "C:\\repo\\desktop\\node_modules\\electron\\dist\\electron.exe",
    commandLine: "electron.exe",
    createdAtMs: cutoff + 100,
  };
  const ownedByMarker: ProcessRow = {
    pid: 202,
    ppid: 200,
    executablePath: "C:\\repo\\desktop\\node_modules\\electron\\dist\\electron.exe",
    commandLine: `electron.exe --user-data-dir=${marker.toLowerCase()}\\desk`,
    createdAtMs: cutoff + 100,
  };

  expect(isOwnedBrowserOrphan(liveOtherRunner, { roots, livePids, cutoff, marker, platform: "win32" })).toBe(false);
  expect(isOwnedBrowserOrphan(staleOrphanBeforeCutoff, { roots, livePids, cutoff, marker, platform: "win32" })).toBe(false);
  expect(isOwnedBrowserOrphan(newOrphanAfterCutoff, { roots, livePids, cutoff, marker, platform: "win32" })).toBe(true);
  expect(isOwnedBrowserOrphan(ownedByMarker, { roots, livePids, cutoff, marker, platform: "win32" })).toBe(true);
});
