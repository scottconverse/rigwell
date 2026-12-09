// Release signing helper for the Linux update check (desktop/main/update-verify.ts).
//   bun desktop/packaging/sign-update.ts keygen <dir>            writes <dir>/update-private.pem (keep secret) and prints the public key
//   bun desktop/packaging/sign-update.ts sign <private.pem> <file>   writes <file>.sig (base64 Ed25519 signature of the file bytes)
//   bun desktop/packaging/sign-update.ts sign credman <file>         same, with the key read from Windows Credential Manager
//                                                                    (Generic credential "Rigwell update signing key"; use
//                                                                    credman:<name> for another name). The key is never printed.
// The printed public key (base64 of the 32 raw bytes) is what goes into the app's updatePublicKey setting.
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const CREDMAN_TARGET = "Rigwell update signing key";

/** Reads a Generic credential's secret bytes from Windows Credential Manager (Windows only). */
export function readCredential(target: string): Buffer {
  if (process.platform !== "win32") throw new Error("credman keys work only on Windows");
  if (!/^[\w .:-]{1,200}$/.test(target)) throw new Error("Invalid credential name");
  const script = `$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public static class RwCredRead {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct C { public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten; public int BlobSize; public IntPtr Blob;
    public int Persist; public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName; }
  [DllImport("advapi32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CredRead(string t, int type, int flags, out IntPtr c);
  [DllImport("advapi32.dll")] static extern void CredFree(IntPtr p);
  public static string Read(string t) { IntPtr p; if (!CredRead(t, 1, 0, out p)) throw new System.ComponentModel.Win32Exception();
    try { var c = (C)Marshal.PtrToStructure(p, typeof(C)); var b = new byte[c.BlobSize]; Marshal.Copy(c.Blob, b, 0, b.Length);
      return Convert.ToBase64String(b); } finally { CredFree(p); } }
}
"@
[Console]::Out.Write([RwCredRead]::Read($env:RIGWELL_CRED_TARGET))`;
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { encoding: "utf8", env: { ...process.env, RIGWELL_CRED_TARGET: target }, windowsHide: true });
  if (r.status !== 0 || !r.stdout.trim()) throw new Error(`Could not read credential "${target}" from Windows Credential Manager.`);
  return Buffer.from(r.stdout.trim(), "base64");
}

/** Loads the private key from a PEM file path, or from Credential Manager for "credman" / "credman:<name>". */
export function loadPrivateKey(source: string) {
  if (source === "credman" || source.startsWith("credman:")) return createPrivateKey(readCredential(source.slice(8) || CREDMAN_TARGET));
  return createPrivateKey(readFileSync(source));
}

if (import.meta.main) {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "keygen" && a) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    mkdirSync(a, { recursive: true });
    writeFileSync(join(a, "update-private.pem"), privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    const raw = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(-32);
    console.log(`public key (updatePublicKey): ${raw.toString("base64")}`);
  } else if (cmd === "sign" && a && b) {
    const sig = sign(null, readFileSync(b), loadPrivateKey(a));
    writeFileSync(b + ".sig", sig.toString("base64") + "\n");
    console.log(`wrote ${b}.sig`);
  } else {
    console.error("usage: sign-update.ts keygen <dir> | sign <private.pem | credman[:<name>]> <file>");
    process.exit(2);
  }
}
