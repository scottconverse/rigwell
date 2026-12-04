import { afterEach, describe, expect, test } from "bun:test";
import { createServer, type AddressInfo, type Server } from "node:net";
import {
  DEFAULT_LOCALHOST_PORTS,
  detectLocalhostUrls,
  labelForLocalhostPort,
} from "../../desktop/main/localhost-ports.ts";
import {
  browserTabsReducer,
  closeTab,
  createBrowserTabsState,
  initialBrowserTabsState,
  normalizeBrowserUrl,
  openTab,
  selectTab,
  updateTabTitle,
  updateTabUrl,
} from "../../desktop/renderer/lib/browser-tabs.ts";

function listenEphemeral(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => socket.end());
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe("detectLocalhostUrls", () => {
  const servers: Server[] = [];

  afterEach(async () => {
    while (servers.length) {
      const s = servers.pop()!;
      await closeServer(s);
    }
  });

  test("detects an open ephemeral localhost TCP server and omits closed ports", async () => {
    const open = await listenEphemeral();
    servers.push(open.server);

    const closed = await listenEphemeral();
    const closedPort = closed.port;
    await closeServer(closed.server);

    const found = await detectLocalhostUrls({
      ports: [open.port, closedPort],
      timeoutMs: 300,
    });

    expect(found).toEqual([
      {
        port: open.port,
        url: `http://localhost:${open.port}`,
        ...(labelForLocalhostPort(open.port) ? { label: labelForLocalhostPort(open.port) } : {}),
      },
    ]);
    expect(found.some((entry) => entry.port === closedPort)).toBe(false);
  });

  test("labels common dev server ports and deduplicates/validates ports", async () => {
    const openSet = new Set([3000, 5173, 8000, 9999]);
    const found = await detectLocalhostUrls({
      ports: [3000, 5173, 5173, 8000, 8080, 9999, -1, 0, 70000],
      probe: async (port) => openSet.has(port),
    });

    expect(found).toEqual([
      { port: 3000, url: "http://localhost:3000", label: "Dev / Next" },
      { port: 5173, url: "http://localhost:5173", label: "Vite" },
      { port: 8000, url: "http://localhost:8000", label: "API / Python" },
      { port: 9999, url: "http://localhost:9999" },
    ]);
  });

  test("default port list includes standard dev server ports", () => {
    for (const port of [3000, 3001, 4000, 4173, 4200, 4321, 5000, 5173, 5174, 8000, 8080, 8081, 8787, 8888, 9000]) {
      expect(DEFAULT_LOCALHOST_PORTS).toContain(port);
    }
  });
});

describe("browserTabsReducer", () => {
  test("openTab creates normalized tabs, increments ids, and activates by default", () => {
    let state = initialBrowserTabsState;
    state = browserTabsReducer(state, { type: "openTab", url: "localhost:5173" });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({
      id: "tab-1",
      src: "http://localhost:5173",
      url: "http://localhost:5173",
      title: "",
      loading: true,
    });
    expect(state.activeId).toBe("tab-1");

    state = openTab(state, "https://example.com", { activate: false, title: "Example" });
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[1]).toMatchObject({
      id: "tab-2",
      src: "https://example.com",
      url: "https://example.com",
      title: "Example",
    });
    expect(state.activeId).toBe("tab-1");
  });

  test("selectTab switches active tab and ignores unknown ids", () => {
    let state = createBrowserTabsState("http://localhost:3000");
    state = openTab(state, "http://localhost:5173");
    expect(state.activeId).toBe("tab-2");

    state = selectTab(state, "tab-1");
    expect(state.activeId).toBe("tab-1");

    const unchanged = selectTab(state, "tab-missing");
    expect(unchanged).toBe(state);
  });

  test("updateTabUrl and updateTabTitle update target tab immutably without mutating src", () => {
    let state = createBrowserTabsState("http://localhost:3000");
    state = openTab(state, "http://localhost:5173");

    state = updateTabUrl(state, "tab-1", "http://localhost:3000/dashboard");
    state = updateTabTitle(state, "tab-1", "Dashboard");

    expect(state.tabs[0].src).toBe("http://localhost:3000");
    expect(state.tabs[0].url).toBe("http://localhost:3000/dashboard");
    expect(state.tabs[0].title).toBe("Dashboard");
    expect(state.tabs[1].url).toBe("http://localhost:5173");
    expect(state.tabs[1].title).toBe("");
  });

  test("closeTab updates activeId cleanly across middle, last, inactive, and final tab closures", () => {
    let state = createBrowserTabsState("http://localhost:3000");
    state = openTab(state, "http://localhost:5173");
    state = openTab(state, "http://localhost:8000");
    expect(state.activeId).toBe("tab-3");

    // Closing inactive tab keeps activeId unchanged
    state = closeTab(state, "tab-1");
    expect(state.tabs.map((t) => t.id)).toEqual(["tab-2", "tab-3"]);
    expect(state.activeId).toBe("tab-3");

    // Closing active last tab falls back to previous tab
    state = closeTab(state, "tab-3");
    expect(state.tabs.map((t) => t.id)).toEqual(["tab-2"]);
    expect(state.activeId).toBe("tab-2");

    // Closing final tab leaves activeId empty
    state = closeTab(state, "tab-2");
    expect(state.tabs).toHaveLength(0);
    expect(state.activeId).toBe("");
  });

  test("moveTab and stepTab reorder and cycle tabs", () => {
    let state = createBrowserTabsState("http://localhost:3000");
    state = openTab(state, "http://localhost:5173");
    state = openTab(state, "http://localhost:8000");

    state = browserTabsReducer(state, { type: "moveTab", id: "tab-3", dir: -1 });
    expect(state.tabs.map((t) => t.id)).toEqual(["tab-1", "tab-3", "tab-2"]);

    state = browserTabsReducer(state, { type: "stepTab", dir: 1 });
    expect(state.activeId).toBe("tab-2");

    state = browserTabsReducer(state, { type: "stepTab", dir: 1 });
    expect(state.activeId).toBe("tab-1");
  });

  test("normalizeBrowserUrl handles blank, localhost, domains, and search queries", () => {
    expect(normalizeBrowserUrl("")).toBe("about:blank");
    expect(normalizeBrowserUrl("localhost:5173/app")).toBe("http://localhost:5173/app");
    expect(normalizeBrowserUrl("127.0.0.1:8000")).toBe("http://127.0.0.1:8000");
    expect(normalizeBrowserUrl("example.com")).toBe("https://example.com");
    expect(normalizeBrowserUrl("bun test")).toBe("https://duckduckgo.com/?q=bun%20test");
  });
});
