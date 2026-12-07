# Install Rigwell

Rigwell runs locally. Its desktop packages include the daemon and Bun runtime;
users do not need a separate Node or Bun installation to open the packaged app.
Git and ripgrep are needed for coding work. Provider access is configured after
installation; opening Rigwell does not require a model credential.

Use artifacts from the exact candidate recorded in the release notes. Do not
mix an installer, update metadata or signatures from different builds. Verify
the published checksum before installing and keep the previous installer and
a backup of your Rigwell profile when upgrading.

## Windows

Current release: [signed Windows 0.6.3 installer](https://github.com/scottconverse/rigwell/releases/download/v0.6.3/rigwell-setup-0.6.3-x64.exe). See [0.6.3 release notes](release-0.6.3.md).

Run `rigwell-setup-0.6.3-x64.exe`. Every program file and installer plugin is Authenticode-signed for Smart-App-Control-clean installation. The NSIS installer installs for the current
user and lets you choose its destination. Verify the installer signature in
Properties > Digital Signatures: the publisher must be Scott Converse. The
release receipt records the expected SHA-256 and timestamp. A missing or invalid
signature is not a signed release.

Open Rigwell from its shortcut. On first run, the home page offers account
sign-in and configuration of an API or local model. Existing official-client
subscription profiles use those clients' own sign-in and refresh; Rigwell
continues to coordinate its sessions and Workstreams. Rigwell also supports
direct provider adapters. AWS access is optional and requires the user's own
account; no AWS live acceptance is claimed for this build.

Uninstall with Windows Installed Apps. Back up profile data before removal.
Reinstalling an older binary is a manual rollback and does not reverse profile
data migrations.

## macOS

Current release: [signed, Apple-notarized macOS 0.6.3 installer (.pkg)](https://github.com/scottconverse/rigwell/releases/download/v0.6.3/Rigwell-0.6.3-arm64.pkg).

Double-click `Rigwell-0.6.3-arm64.pkg` and follow the standard macOS Installer
prompts. The package is signed with Developer ID certificates, notarized by
Apple, and stapled so Gatekeeper verifies it cleanly without bypass steps.
Open `Rigwell.app` from `/Applications` to configure account or local-model
access. Keep the `.pkg` until the upgrade has been checked.

You can verify the package signature and notarization ticket from Terminal:

```sh
pkgutil --check-signature Rigwell-0.6.3-arm64.pkg
xcrun stapler validate Rigwell-0.6.3-arm64.pkg
```

## Linux

Current release: [Linux 0.6.3 AppImage](https://github.com/scottconverse/rigwell/releases/download/v0.6.3/rigwell-0.6.3-x86_64.AppImage) and [Linux 0.6.3 Debian package](https://github.com/scottconverse/rigwell/releases/download/v0.6.3/rigwell-0.6.3-amd64.deb).

Install the Debian package with your package manager:

```sh
sudo apt install ./rigwell-0.6.3-amd64.deb
```

Alternatively, make the AppImage executable and run it from a directory you
own. AppImage operation may require your distribution's FUSE compatibility
package. The signed update tarball contains one `Rigwell.AppImage` and is
verified against the embedded release public key before replacing an existing
AppImage. It is not an arbitrary source archive.

File > Restore previous Linux version restores the locally retained previous
AppImage after confirmation. For Debian installations, reinstall the previous
package with the package manager. Profile data is separate from binary rollback.
See [release updates](release-updates.md) for signature and rollback behavior.

## First run and profiles

The default agent profile is `~/.rigwell`. Desktop appearance and update
preferences are stored separately from agent settings inside that profile.
Named local profiles use isolated settings, sessions and credential namespaces.
Selecting a model or enabling a connector remains explicit. Do not paste
credentials into a chat transcript or commit them to a repository.

## Candidate acceptance

The platform workflows build installers from the candidate checkout. Installed
acceptance installs NSIS on a clean Windows runner, mounts and copies the DMG
on macOS, and installs the Debian package on Linux. It starts the installed app
with an empty isolated profile, verifies the bundled runtime process and local
daemon, and checks the first-run model setup page. No model is called and no
personal settings or credentials are imported. Packages and JSON receipts are
retained as workflow artifacts for seven days.

### Windows 0.5.2 release

See the [0.5.2 release notes](release-0.5.2.md) for the current signed installer. The release assets include the signing receipt and the clean-install acceptance record.

### Windows 0.4.1 patch history

The Windows installer is built from runtime source `2267038`, including fixes
`6a63f66`. Azure sign-only run `43945597302` returned final bytes with SHA-256
`bcfb08613452b53092a4498d9de7d7161fb3338cf3e6468c070b409d97f39be2`
and length 153,492,432 bytes. Halo independently verified the valid Scott
Converse publisher, Microsoft timestamp and receipt hashes before silently
upgrading from 0.4.0. All 64 agent data files and 59 desktop-profile files
matched the pre-install backups. Credential readback passed without writes.
Installed payload hashes matched the build. Five installed-daemon/desktop
controller checks passed, including proposal reattachment; a live native
approval executed an independently checked marker command. The installed CLI
listed all 43 evaluation tasks. No interactive app window was used on Halo.
Only the setup installer is signed; the inner app and uninstaller are not
individually signed. No new signed updater-dialog or rollback trial is claimed.

Final pre-publication commit `ce6d3cd` passed Linux core/desktop run
`43946800706`, Windows/macOS tests, packaging and clean-runner installation
`43946800709`, and website build/deploy `43946801429`. The exact signed runtime
is unchanged by subsequent release-documentation updates.

### Retained 0.4.0 cross-platform evidence

The 0.4.0 packages are built from source `28cac5b`. Runs `43742095558`
and `43742095548` passed all four required Linux, macOS and Windows jobs,
including real installed first run and all 43 bundled evaluation tasks. The
Windows installer registers its URL handler before first launch; an actual
Windows-shell deep link reached Workstreams. Linux release run `43742725196`
passed packaged installation, upgrade and rollback.

The retained 0.4.0 signed Windows setup installer has SHA-256
`19d3a80b6e46065cb612d9ba69d0ab15a8cf23699a541d2130c31e9a78a6730c`.
Signing run `43743441653` passed; its returned bytes, signing receipt,
Scott Converse publisher and Microsoft timestamp were independently verified
on Windows. The application executable and uninstaller are not individually
signed in this branch's packaging path. Signed release acceptance run `43743716936` passed actual baseline installation,
0.4.0 upgrade, registered deep-link delivery and explicit local rollback.
Remote downgrade was refused. Native updater-dialog interaction is not claimed.

The published release includes final-byte checksums and acceptance metadata.
Documentation-only successors do not change these packaged inputs. These
runner results do not establish a real Mac hardware pass. Do not label a
temporary profile on Halo a clean machine.
