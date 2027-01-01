# Desktop control

Rigwell can see and control the desktop it runs on through [DeskDive](https://github.com/lymvista/DeskDive),
a small Rust core with OS capture and input backends. The core is bundled, so a single machine is enough: no
second computer, no network service, no credentials. DeskDive is Apache-2.0 and MIT (see licenses/deskdive-LICENSE-APACHE
and licenses/deskdive-LICENSE-MIT); only the core ships, not its optional Python worker packs.

## Enable it

Connectors dialog, Catalog tab, Add "DeskDive desktop control". There are no inputs and no sign-in. The entry
is stdio, starts `deskdive mcp`, and comes from the bundled catalog; `{{rigwell.deskdive}}` resolves to the
executable this build carries in resources/deskdive. A development checkout resolves it from
desktop/build/stage/deskdive after bun run deskdive:fetch.

The same server can be added by hand in mcp.json (user level, or a project's .rigwell/mcp.json):

~~~json
{
  "mcpServers": {
    "deskdive": { "type": "stdio", "command": "<absolute path to deskdive.exe>", "args": ["mcp"] }
  }
}
~~~

RIGWELL_DESKDIVE overrides the bundled path, which is how a locally built DeskDive is tested:

~~~powershell
$env:RIGWELL_DESKDIVE = "C:\Users\you\DeskDive\target\release\deskdive.exe"
~~~

Adding the entry stores the resolved absolute path in mcp.json, so reinstalling to a different folder means
removing and re-adding it.

## Who plans

By default DeskDive acts as hands and eyes only. Rigwell's own model decides what to do and calls the tools;
DeskDive captures the screen and injects the input. No DeskDive model configuration is needed, so this works
on a box with no cloud keys and no local model.

Six tools appear: desktop_observe, desktop_act, overlay_annotate, session_status, session_resume and
session_stop. Coordinates are normalized 0 to 1 against the response's bounds, and every observation carries
the monitor list, the active window and the pointer.

Two arguments are worth passing on every observe on a multi-monitor or high-DPI machine:

- monitor_id, for example `\\.\DISPLAY7`, captured from the observation itself. On multi-monitor setups,
  upstream v0.5.2 captures the whole virtual desktop by default; pass both `monitor_id` and `max_size`
  (for example `[1280, 720]`) to read one monitor cleanly. Rigwell appends this reminder to
  `desktop_observe`'s description automatically.
- max_size [1280, 720]. With v0.5.2, `monitor_id` plus `max_size` returns a 1280x720 JPEG of one monitor
  in 68 to 88 ms on this hardware; passing `max_size` alone squashes the whole virtual desktop.

Measured on an AMD Ryzen AI MAX+ 395 with the Radeon 8060S integrated GPU, Windows 11, two 2560x1440
displays:

| Call | Time |
| --- | --- |
| session_status round trip | 0.24 ms (0.38 ms p95) |
| desktop_observe, scoped 1280x720 PNG | 139 to 303 ms, depending on screen content |
| pointer move | 5.0 ms (5.9 ms p95) |
| click at a known point, with OS verification | 75 ms (79 ms p95) |
| click by query, grounding pass, warm | 1.5 s |
| type 60 characters | 49 ms |

The observe range is wide because the frame is a lossless PNG: an empty desktop compresses to about 200 KB
in 139 ms, and a screen full of text and gradients took 303 ms at 336 KB. Capture is the whole cost on
Windows; the MCP hop around it is a fraction of a millisecond.

The click by query figure includes a grounding pass. Before the scoped-capture fix this machine aimed at the
wrong key on a full-desktop frame, and the click path ran to the 60 s limit until the motor fix reported
completion on the press.

## Let DeskDive plan instead

If you would rather have the core's own planner drive, give the server a config file. Its tools accept a
goal-level target such as a query string, and the core resolves and acts. Point args at the file:

~~~json
{ "type": "stdio", "command": "<path to deskdive>", "args": ["mcp", "--config", "<absolute path to deskdive.toml>"] }
~~~

~~~toml
# deskdive.toml. The planner is a local model served through Ollama; a larger budget than the
# built-in 60 s is usually needed for a slow or integrated GPU.
model_timeout_secs = 300

[routing]
speech = "disabled"
brain = "local"
motor = "direct"
verify = "os"

[profiles.local]
adapter = "ollama"
model = "<your local model>"
~~~

A 35B-class mixture model resident on the integrated GPU took 509 ms per step with a warm prompt prefix,
1025 ms with thinking off, and 4791 ms with thinking on. The default 60 s deadline is reached by multi-step
tasks on that hardware, so raise model_timeout_secs before reporting a slow first step.

The measurements above were recorded against the earlier pinned build (`v0.2.0-rigwell.2`, with pull
requests 37, 38, 40, 42 and 71 applied). Upstream `lymvista/DeskDive` `v0.5.2` is now pinned instead.
On this Windows box, `v0.5.2` initialized in 418 to 1,015 ms (about 420 ms after that), returned a
3840x1080 JPEG of the full virtual desktop in 96 to 120 ms when called with no arguments, returned a
1280x720 JPEG of one monitor in 68 to 88 ms with `monitor_id` and `max_size`, and ran `desktop_act`
pointer moves in 127 to 157 ms with no approval step. Real local mouse or keyboard input pauses the
session with `pause_cause: "physical_takeover"` and releases held keys until a human clicks **Resume** in
the local DeskDive HUD; MCP `session_resume` is read-only. Rigwell's MCP tool bridge
(`src/mcp/deskdive-hints.ts`) appends single-monitor guidance to `desktop_observe`, HUD-resume guidance to
`session_resume`, and a short resume note to paused tool results.

## What each platform gets

Verified means measured on that platform by this project. Shipped means the code path exists and is covered
by the upstream test suite, but no measurement on that hardware is claimed here.

| Platform | Capture and input | Local planner | Worker packs |
| --- | --- | --- | --- |
| Windows 11, AMD (Ryzen AI MAX+ 395, Radeon 8060S) | Verified: GDI capture, SendInput, capture exclusion, OS click verification | Verified: Ollama on the integrated GPU | Reference path only; VLX is not supported on Windows AMD |
| Windows 11, NVIDIA | Shipped, same backend | Shipped | Optional, not bundled; install separately |
| Windows 10 | Shipped | Shipped | Optional, not bundled |
| Linux with X11 | Shipped: binary built and doctor runs, capture not measured | Shipped | Optional, not bundled |
| Linux on AMD | Shipped: doctor reports the AMD GPU, capture not measured | Shipped | Unverified on this build |
| Linux on Wayland | Capture only | Not applicable | Not applicable |
| macOS, Apple silicon | Shipped: binary built and doctor runs, capture not measured | Shipped | Not bundled |
| CPU only | Shipped | Whatever model you point it at | Not applicable |

Two claims this table deliberately does not make. The upstream 49 ms per step figure was measured on an
NVIDIA laptop GPU and is not reachable on an integrated GPU; the planner dominates there. And a machine with
no discrete accelerator runs the core and the OS verification path completely, but the heavier worker packs
are a separate install with their own GPU requirements.

## Building a release that carries it

The binary is not committed. `bun run deskdive:fetch` downloads the pinned `v0.5.2` release asset from
`lymvista/DeskDive` for this platform, checks the published SHA-256, and stages it in
`desktop/build/stage/deskdive`, where electron-builder copies it to `resources/deskdive`. Pass `--target` to
stage another platform's binary and `--check` to verify a pin without staging.

Three targets are pinned: Windows x64, Linux x64 and macOS arm64. Any other platform stops the fetch with a
message naming the pinned targets, so use an upstream build there.

The upstream Windows `v0.5.2` binary is unsigned. Windows release packaging (`bun run package:win:signed` in
`desktop/`) passes `--sign` to `fetch:deskdive` so `deskdive.exe` is Authenticode-signed through
`desktop/packaging/sign-civiccast.cjs` before electron-builder bundles it:

~~~powershell
$env:RIGWELL_SIGN = "civiccast"
bun run deskdive:fetch -- --sign
cd desktop; bun run package:win
~~~

Bump VERSION and every digest in scripts/fetch-deskdive.ts together, from the release's SHA256SUMS file.
