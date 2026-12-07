// Clean-room Tailscale status & MagicDNS discovery for private Tailnet phone/remote access.
// Shells out to `tailscale status --json` with a testable CommandRunner seam; never opens public ports.
import { spawnRunner, type CommandRunner } from "../storage/credentials.ts";

export interface TailscaleInfo {
  installed: boolean;
  running: boolean;
  backendState?: string;
  hostName?: string;
  dnsName?: string;
  ipv4?: string;
  ipv6?: string;
  ips: string[];
}

export interface TailscaleDeps {
  run?: CommandRunner;
  has?: () => boolean;
}

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Discover local Tailscale node status (IPv4 100.x.y.z + MagicDNS name) without modifying network config. */
export function detectTailscale(deps: TailscaleDeps = {}): TailscaleInfo {
  const has = deps.has ?? (() => !!Bun.which("tailscale"));
  if (!has()) return { installed: false, running: false, ips: [] };
  const run = deps.run ?? spawnRunner;
  const r = run(["tailscale", "status", "--json"]);
  if (r.code !== 0 || !r.stdout.trim()) {
    return { installed: true, running: false, ips: [] };
  }
  let parsed: any;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    return { installed: true, running: false, ips: [] };
  }
  const backendState = typeof parsed?.BackendState === "string" ? parsed.BackendState : undefined;
  const self = parsed?.Self && typeof parsed.Self === "object" ? parsed.Self : undefined;
  const rawIps: string[] = Array.isArray(self?.TailscaleIPs)
    ? self.TailscaleIPs.filter((v: unknown): v is string => typeof v === "string" && v.trim().length > 0)
    : [];
  const ipv4 = rawIps.find((ip) => IPV4_RE.test(ip));
  const ipv6 = rawIps.find((ip) => ip.includes(":"));
  const rawDns = typeof self?.DNSName === "string" ? self.DNSName.trim().replace(/\.$/, "") : undefined;
  const hostName = typeof self?.HostName === "string" && self.HostName.trim() ? self.HostName.trim() : undefined;
  const online = self?.Online !== false;
  const running = backendState === "Running" && online && rawIps.length > 0;
  return {
    installed: true,
    running,
    ...(backendState ? { backendState } : {}),
    ...(hostName ? { hostName } : {}),
    ...(rawDns ? { dnsName: rawDns } : {}),
    ...(ipv4 ? { ipv4 } : {}),
    ...(ipv6 ? { ipv6 } : {}),
    ips: rawIps,
  };
}

/** Build the private HTTPS URL for a Rigwell phone listener reachable over Tailscale. */
export function tailscalePhoneUrl(info: TailscaleInfo, port: number): string | undefined {
  if (!info.running || !Number.isInteger(port) || port <= 0) return undefined;
  const host = info.dnsName || info.ipv4;
  if (!host) return undefined;
  return `https://${host}:${port}`;
}
