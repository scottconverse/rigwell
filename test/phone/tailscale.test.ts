import { describe, expect, test } from "bun:test";
import { detectTailscale, tailscalePhoneUrl } from "../../src/phone/tailscale.ts";

describe("clean-room Tailscale discovery", () => {
  test("returns installed=false when tailscale CLI is missing", () => {
    const info = detectTailscale({ has: () => false });
    expect(info).toEqual({ installed: false, running: false, ips: [] });
    expect(tailscalePhoneUrl(info, 47823)).toBeUndefined();
  });

  test("parses running Tailscale status with MagicDNS and IPv4/IPv6", () => {
    const sample = JSON.stringify({
      BackendState: "Running",
      Self: {
        HostName: "halo",
        DNSName: "halo.tail12345.ts.net.",
        Online: true,
        TailscaleIPs: ["100.64.12.34", "fd7a:115c:a1e0::1"],
      },
    });
    const info = detectTailscale({
      has: () => true,
      run: () => ({ code: 0, stdout: sample }),
    });
    expect(info.installed).toBe(true);
    expect(info.running).toBe(true);
    expect(info.hostName).toBe("halo");
    expect(info.dnsName).toBe("halo.tail12345.ts.net");
    expect(info.ipv4).toBe("100.64.12.34");
    expect(info.ipv6).toBe("fd7a:115c:a1e0::1");
    expect(tailscalePhoneUrl(info, 47823)).toBe("https://halo.tail12345.ts.net:47823");
  });

  test("falls back to IPv4 when MagicDNS is unset and handles stopped state", () => {
    const noDns = detectTailscale({
      has: () => true,
      run: () => ({
        code: 0,
        stdout: JSON.stringify({ BackendState: "Running", Self: { Online: true, TailscaleIPs: ["100.77.88.99"] } }),
      }),
    });
    expect(tailscalePhoneUrl(noDns, 8443)).toBe("https://100.77.88.99:8443");

    const stopped = detectTailscale({
      has: () => true,
      run: () => ({
        code: 0,
        stdout: JSON.stringify({ BackendState: "Stopped", Self: { Online: false, TailscaleIPs: ["100.77.88.99"] } }),
      }),
    });
    expect(stopped.running).toBe(false);
    expect(tailscalePhoneUrl(stopped, 8443)).toBeUndefined();
  });

  test("handles CLI errors and invalid JSON safely", () => {
    expect(detectTailscale({ has: () => true, run: () => ({ code: 1, stdout: "" }) }).running).toBe(false);
    expect(detectTailscale({ has: () => true, run: () => ({ code: 0, stdout: "not-json" }) }).running).toBe(false);
  });
});
