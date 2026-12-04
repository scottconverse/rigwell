// Automatic localhost dev-server port discovery for the desktop browser pane.
import { createConnection } from "node:net";

export interface DetectedLocalhostUrl {
  port: number;
  url: string;
  label?: string;
}

export interface DetectLocalhostOptions {
  ports?: number[];
  timeoutMs?: number;
  probe?: (port: number) => Promise<boolean>;
}

export const DEFAULT_LOCALHOST_PORTS: readonly number[] = [
  3000,
  3001,
  4000,
  4173,
  4200,
  4321,
  5000,
  5173,
  5174,
  8000,
  8080,
  8081,
  8787,
  8888,
  9000,
];

const PORT_LABELS: Readonly<Record<number, string>> = {
  3000: "Dev / Next",
  3001: "Dev",
  4000: "GraphQL / Phoenix",
  4173: "Vite Preview",
  4200: "Angular",
  4321: "Astro",
  5000: "Flask / API",
  5173: "Vite",
  5174: "Vite",
  8000: "API / Python",
  8080: "HTTP / Dev",
  8081: "Metro / Dev",
  8787: "Wrangler",
  8888: "Jupyter",
  9000: "Dev / PHP",
};

function probeHostPort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const socket = createConnection({ host, port });

    const finish = (open: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.destroy();
      resolve(open);
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

/** Fast TCP connect probe against loopback (IPv4 and IPv6), cleanly destroying sockets. */
export async function probeLocalhostPort(port: number, timeoutMs = 150): Promise<boolean> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  const boundedTimeout = Math.max(20, Math.min(timeoutMs, 5_000));
  const ipv4 = await probeHostPort("127.0.0.1", port, boundedTimeout);
  if (ipv4) return true;
  return probeHostPort("::1", port, boundedTimeout);
}

export function labelForLocalhostPort(port: number): string | undefined {
  return PORT_LABELS[port];
}

/**
 * Concurrently probes common (or caller-specified) localhost ports and returns
 * the reachable `http://localhost:<port>` URLs in input order.
 */
export async function detectLocalhostUrls(opts: DetectLocalhostOptions = {}): Promise<DetectedLocalhostUrl[]> {
  const timeoutMs = opts.timeoutMs ?? 150;
  const probe = opts.probe ?? ((port: number) => probeLocalhostPort(port, timeoutMs));
  const rawPorts = opts.ports ?? DEFAULT_LOCALHOST_PORTS;

  const seen = new Set<number>();
  const ports: number[] = [];
  for (const p of rawPorts) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535 && !seen.has(p)) {
      seen.add(p);
      ports.push(p);
    }
  }

  const results = await Promise.all(
    ports.map(async (port): Promise<DetectedLocalhostUrl | null> => {
      let open = false;
      try {
        open = await probe(port);
      } catch {
        open = false;
      }
      if (!open) return null;
      const label = labelForLocalhostPort(port);
      return label
        ? { port, url: `http://localhost:${port}`, label }
        : { port, url: `http://localhost:${port}` };
    }),
  );

  return results.filter((entry): entry is DetectedLocalhostUrl => entry !== null);
}
