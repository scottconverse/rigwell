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

- monitor_id, for example `\\.\DISPLAY7`, captured from the observation itself. The pinned build already
  limits a capture with no arguments to the active monitor at 1280x720; pass this to read another monitor.
- max_size [1280, 720]. Capture cost is the Windows cost, not the MCP cost: a scoped 1280x720 frame took
  139 to 303 ms end to end through MCP, while a native 2560x1440 frame took 331 ms.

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

The measurements above come from the build this repository pins: upstream v0.2.0 with five open pull requests
applied (37, 38, 40, 42 and 71). Scoped capture and model_timeout_secs are part of that binary, so the default
capture already limits itself to the active monitor at 1280x720. Passing monitor_id and max_size is still the
way to ask for a different monitor or a different size. Pull request 71 keeps absolute pointer moves and
readback in physical pixels when monitors use different scale factors, so a mixed-DPI desktop no longer moves
the pointer to a scaled fraction of the requested position.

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

The binary is not committed. bun run deskdive:fetch downloads the pinned v0.2.0-rigwell.2 release asset for
this platform, checks the published SHA-256, and stages it in desktop/build/stage/deskdive, where
electron-builder copies it to resources/deskdive. Pass --target to stage another platform's binary and --check
to verify a pin without staging.

v0.2.0-rigwell.2 is built from upstream acabc64 with the five pull requests above applied, and published on
scottconverse/DeskDive because those pull requests are still open upstream. Three targets are pinned: Windows
x64, Linux x64 and macOS arm64. Any other platform stops the fetch with a message naming the pinned targets,
so use an upstream build there. The macOS archive was rebuilt for this release even though pull request 71
touches only the Windows backend, so its product code matches v0.2.0-rigwell.1. The pin returns to
lymvista/DeskDive once the pull requests are merged.

The Windows asset is Authenticode signed already. Sign again only after staging a binary built by hand;
sign-civiccast reports a valid existing signature and leaves the file alone:

~~~powershell
$env:RIGWELL_SIGN = "civiccast"
bun run deskdive:fetch -- --sign
cd desktop; bun run package:win
~~~

Bump VERSION and every digest in scripts/fetch-deskdive.ts together, from the release's SHA256SUMS file.
