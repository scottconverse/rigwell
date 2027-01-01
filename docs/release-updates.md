# Release updates

The default feed is the `latest/download` folder of GitHub Releases in
`scottconverse/rigwell`. Settings > General or `RIGWELL_UPDATE_URL` can select
another feed. An explicitly empty saved URL disables checking. Development
builds do not automatically contact the public feed.

Generate metadata only after signing, using the final uploaded bytes:

```powershell
bun desktop/packaging/prepare-feed.ts win32 0.5.2 C:/release/rigwell-setup-0.5.2-x64.exe
bun desktop/packaging/prepare-feed.ts darwin 0.1.0 /release/rigwell-0.1.0-arm64.zip /release/rigwell-0.1.0-arm64.dmg
bun desktop/packaging/prepare-feed.ts linux 0.1.0 /release/rigwell-0.1.0-x64.AppImage
```

This writes `latest.yml`, `latest-mac.yml` or `latest-linux.yml` beside the
artifacts without uploading anything. Windows needs one installer; macOS needs
a ZIP, with an optional DMG. Linux needs a base64 Ed25519 `.sig` file beside
each artifact. Hashes and lengths are recomputed from the final files. Do not
reuse unsigned metadata or blockmaps after signing. Generate a new Windows
blockmap from the final signed installer with the bundled app-builder binary:

```powershell
& desktop/node_modules/app-builder-bin/win/x64/app-builder.exe blockmap --input=C:/release/rigwell-setup-0.5.2-x64.exe --output=C:/release/rigwell-setup-0.5.2-x64.exe.blockmap
```

The Linux tarball contains exactly one regular `Rigwell.AppImage`. Prepare,
sign and describe the archive in that order:

```powershell
bun desktop/packaging/linux-release.ts /release/rigwell-0.1.0-x64.AppImage /release/rigwell-0.1.0-x64.tar.gz
bun desktop/packaging/sign-update.ts sign /private/update-private.pem /release/rigwell-0.1.0-x64.tar.gz
bun desktop/packaging/prepare-feed.ts linux 0.1.0 /release/rigwell-0.1.0-x64.tar.gz
```

### Required Linux release steps

CI builds the Linux AppImage but does not sign it, because the private key
never leaves the release owner's PC. The CI `latest-linux.yml` has no
signature. Do not upload it: the app refuses an unsigned update. (0.8.1 and
0.8.2 shipped that way. 0.8.2 was signed after release; 0.8.1 was not.)

On the release PC, in the folder that holds every file to upload:

```powershell
bun desktop/packaging/sign-update.ts sign credman C:/release/rigwell-0.9.1-x86_64.AppImage
bun desktop/packaging/prepare-feed.ts linux 0.9.1 C:/release/rigwell-0.9.1-x86_64.AppImage
```

Then add the `.sig` file and the new `latest-linux.yml` to `SHA256SUMS.txt`, and
run the guard on the exact folder you will upload:

```powershell
bun desktop/packaging/check-release.ts C:/release
```

Publish only when it prints `OK`. It refuses a Linux artifact with no signed
feed entry, a signature that does not verify against the key the app embeds,
a missing or different `.sig`, a wrong size or hash, and a `SHA256SUMS.txt`
that is missing, wrong or incomplete. Upload the `.sig` file with the release.

Official builds embed the public half of the release key. The private half is
held outside the checkout under the release owner's local application data,
with a directory ACL restricted to that owner and SYSTEM on Windows. A copy is
stored in Windows Credential Manager as the Generic credential
`Rigwell update signing key`; `sign-update.ts sign credman <file>` reads it
there and never prints it. Back up that key securely; do not add it to Git or
upload it with release artifacts.
Custom distributions can select their own key in settings or the environment.
The verified archive is parsed without filesystem extraction: only the expected
regular payload is accepted, with checked lengths, header checksum and zero
trailing blocks. Links, traversal names, extra entries and truncated archives
are refused before any installed file is changed.

Publish matching metadata, artifacts and blockmaps together only as an
authorized release. Preparing a local feed does not publish a release.

Windows refuses installation unless the downloaded installer has a valid
Authenticode chain, a timestamp and the exact Scott Converse publisher
distinguished name pinned in `release-config.ts`. A separate check runs before
installation for both fresh and cached downloads. Automatic installation on
quit is disabled so a refused download cannot install later. Failure to run
Windows verification also refuses installation. The verifier uses only the
OS-shipped PowerShell modules, avoiding incompatible module paths inherited
from a PowerShell 7 parent.

On Linux, verified AppImage installation retains the previously installed
file as `.previous`. File > Restore previous Linux version restores those
local bytes after confirmation. A remote feed never offers a lower version.
Back up profile data before upgrading: binary rollback does not reverse data
format changes. Both installation and rollback refuse symbolic links or
nonregular files in their replacement paths.

## The Update button

The title bar keeps an Update button visible in every state. At rest it reads
`Updates`; a click starts a check and the label changes to `Checking...`. The
automatic check every four hours only changes this button and does not open a
dialog. File > Check for Updates uses the same download and install steps. A
failed check shows its reason as the button tooltip and lets the next click try
again. With no feed configured, the tooltip says so and points to Settings >
General.

| Button | Meaning | A click does this |
|---|---|---|
| `Updates` | No update is offered, or the last check found the app current. | Checks again. |
| `Checking...` | A check is running. | Nothing; the button is disabled. |
| `Update available` | The feed offers a newer version. | Starts the download. |
| `Downloading` | The download runs. Windows and macOS show a percentage. | Nothing. |
| `Restart to install` | The update passed its checks. | Restarts and installs. |
| `Update failed` | The download failed. | Tries the download again. |
| `Update refused` | The signature check refused the file. | Downloads and checks again. |

On Windows, Rigwell verifies the signature after the download and again at the
click on `Restart to install`. The installer then runs silently, with no setup
wizard, and starts the new version. On Linux AppImage, the Ed25519 check and the file
replacement occur before the button shows `Restart to install`. The click only
restarts the app.

## Current published platform versions

Rigwell 0.9.1 is the current release candidate on Windows, macOS, and Linux (0.9.0 is the previous published release).
See the [0.9.1 release notes](release-0.9.1.md) for source, verification and
download details.

Windows uses `rigwell-setup-0.9.1-x64.exe`. Its `latest.yml` and blockmap are
generated from the final signed installer, not the unsigned packaging output.
macOS uses `Rigwell-0.9.1-arm64.pkg`, signed with Developer ID certificates,
notarized by Apple and stapled. Linux uses `rigwell-0.9.1-x86_64.AppImage` with
its signed `.sig` and `latest-linux.yml`, plus `rigwell-0.9.1-amd64.deb`.
Every release includes `SHA256SUMS.txt` covering all published assets.

## Acceptance evidence and limits

The local fake feed test covers discovery, signed download, two successive
fixture installations, local rollback and refusal of a remote downgrade.
Additional cases cover tampering, missing signatures and keys, wrong hashes,
failed downloads and linked replacement paths. Windows fake verifier tests
cover invalid results, missing tools, wrong publishers, missing timestamps
and cached installer refusal. These checks do not replace actual packaged
install/update/rollback acceptance.

The baseline Windows installer from runtime commit `7a66c3a` was signed through
the existing owner-approved Azure sign-only workflow, run `43689064653` in the
repository formerly named `civiccast-native`, now redirected to `civiccast`.
The unsigned input SHA-256 was
`8a0636ab54c1adb471d4e0d11ab933b2179de07fb530dbe8f4c55dbaef7f4b6b`;
the signed output SHA-256 is
`31e35944db4be2b7b4c964a5cb0f85e01004b915e05536e74457765545baf5e6`.
Halo independently verified the receipt, valid signature, expected publisher
and Microsoft timestamp. The new runtime verifier accepts that actual signed
installer and refuses its preserved unsigned original. The intake remains an
unpublished draft. This baseline does not contain subsequent updater changes.

The embedded Linux public key and strict tarball install path are implemented;
independent system tar listing/extraction and fake signed-feed upgrade/rollback
checks pass. Clean-runner installed first run passed for all three platforms on
`5fc5687` (runs `43692783551` and `43692783541`), and on corrected runtime
`59dc19d` with all 43 bundled tasks discovered. Real Linux packaged update and
rollback passed on `59dc19d` and again in explicit dispatch `43732261845` on
workflow successor `3787b24`. The receipt distinguishes loopback package
verification from native update-dialog interaction.
macOS packages are signed with Developer ID certificates, notarized by Apple, and stapled by the separate signing workflow using the organization's signing secrets.

For signed Windows package acceptance, dispatch the existing platform workflow
on the working branch with `signed_baseline_run` and `signed_candidate_run`
identifying the retained completed sign-only runs. The isolated Windows runner downloads the preserved signed
baseline and candidate, verifies their receipts and native signatures, then
checks installation, signed loopback upgrade, version readback, refusal of a
remote downgrade and explicit local installer rollback. Its receipt states
that native updater-dialog interaction is not exercised. No signing private
key or personal access token is added to the Rigwell workflow. Corrected signed
runtime `59dc19d` passed this path in run `43731720393`, using signing runs
`43689064653` and `43730993976` for the baseline and candidate respectively.

Linux package upgrade acceptance runs through an explicit dispatch of `ci.yml`
with `baseline_run` naming a retained CI run containing the 0.1.0 package.
Ordinary pushes still check current installers and installed task discovery,
without depending on a historical artifact that will expire. Select available
baseline runs when performing a release check; workflow artifact retention is
not permanent release storage. Do not silently substitute a different baseline
or treat an unavailable artifact as a passing check.
