# PGMac Android Transfer

Move files between your Mac and an Android phone over WiFi, from a two-pane file manager in your browser. The phone is on the left, your Mac is on the right, and you drag files between them.

It uses Android's built-in **Wireless debugging** (ADB), so nothing gets installed on the phone.

## Features

- Browse the phone's shared storage (`/sdcard`) and your Mac side by side
- Drag and drop files and folders in both directions, with multi-select
- Drop files and folders from Finder onto either pane
- **Download & Show in Finder** (**Download & Show in Files** on Linux) for phone items: copies them to your downloads folder and opens it with them selected
- Parallel transfers (1 to 6 at once) with progress, speed, ETA, cancel and retry
- Conflict handling per batch: Replace, Keep both (`name (1).ext`) or Skip
- New folder, rename and delete on both sides (Mac deletes go to the Trash)
- QR code or pairing-code setup for new phones, and automatic reconnect if the connection drops
- Battery level and free storage for the phone, free disk space for the Mac
- Light and dark themes, compact or comfortable rows, full keyboard support

## Requirements

- macOS, or Ubuntu 22.04 or later on x64, or Ubuntu 24.04 or later on arm64 for WiFi (arm64 on 22.04 works over USB only; see [Linux](#linux))
- [Node.js](https://nodejs.org) 22.18 or newer, to run from source
- Android platform tools (`adb`): `brew install android-platform-tools` on macOS; on Linux see [adb on Linux](#adb-on-linux)
- An Android 11+ phone on the same WiFi network as the computer, with **Developer options** enabled

The desktop app is on the [Releases page](https://github.com/PGMacDesign/PGMac-Android-Transfer/releases): the DMG for macOS, or a `.deb` or AppImage for Linux. Each release's notes list a SHA-256 checksum for every file.

## Getting started

```sh
git clone https://github.com/PGMacDesign/PGMac-Android-Transfer.git
cd PGMac-Android-Transfer
npm install
npm start
```

`npm start` builds the UI, starts the server on `http://127.0.0.1:4848` and opens it in your default browser. Stop it with Ctrl+C or **Quit server** in the menu.

The page opens on a link ending in `#token=...`, a secret generated at each start that keeps other programs and other accounts on your Mac out of the API. With `OPEN_BROWSER=0`, open the link printed in the terminal.

### Desktop app (in development)

`npm run app` builds the UI and opens it in its own window instead of a browser tab. It runs the same server on a free port of its own, so it can run alongside `npm start`, and stops the server when you quit.

Quitting (Cmd+Q, or Quit in the menu) with transfers running or queued asks first. Confirming cancels them, removes their partial files and stops every transfer process before the app exits; with nothing running it quits at once. The adb server daemon is left running, since other tools may share it: the app never runs `adb kill-server`.

In the app, you can also drag Mac-pane items out of the window onto Finder, the Desktop or another app, and they arrive as the real files. Phone items still use **Download & Show in Finder**.

The app logs to `~/Library/Logs/PGMac Android Transfer/main.log` (the previous 5 MB in `main.old.log`); **Help > Show Logs** reveals it in Finder.

### Build the desktop app

```sh
npm run make
```

This builds the UI and packages it, with the server and its production dependencies, into a universal (Apple silicon and Intel) app. The DMG lands in `release/`, named `pgmac-android-transfer-<version>-universal.dmg`. Open it and drag the app to Applications. It needs macOS to build.

`npm run make` builds an unsigned app, so macOS won't open it with a double-click the first time. Right-click it in Applications and choose **Open**, then **Open** again in the dialog (on recent macOS versions you may instead need **Open Anyway** under **System Settings > Privacy & Security**). Later launches open normally.

#### Signed builds

```sh
npm run make:signed
```

This signs the app with the Developer ID certificate, enables the hardened runtime, notarizes it with Apple and staples the ticket, so it opens with a double-click on any Mac. The certificate comes from the login keychain, or from `CSC_LINK` and `CSC_KEY_PASSWORD`. Notarization needs one of these credential sets in the environment, and the build stops before packaging without one:

- `APPLE_KEYCHAIN_PROFILE`: the name of a profile stored with `xcrun notarytool store-credentials`.
- `APPLE_API_KEY` (path to the `.p8` key file), `APPLE_API_KEY_ID` and `APPLE_API_ISSUER`: an App Store Connect API key.

Check the result:

```sh
codesign --verify --deep --strict --verbose=2 <app>
spctl --assess --type execute -vv <app>
xcrun stapler validate <app>
```

`<app>` is `release/mac-universal/PGMac Android Transfer.app`.

#### Releasing

The Release workflow (`.github/workflows/release.yml`) builds the signed, notarized DMG on a macOS runner and the Linux packages (a `.deb` and an AppImage, each for x64 and arm64) on an Ubuntu runner. Once both builds pass, it attaches all five files to the tag's GitHub Release, with one SHA-256 line per file in the release notes. Notes you write on the Release are kept; publishing the same tag again replaces only the earlier SHA-256 lines.

1. Set `version` in `package.json` and merge it to `main`.
2. Tag that commit with the same version and push the tag:

   ```sh
   git tag v0.1.0
   git push origin v0.1.0
   ```

3. Approve the run when GitHub asks for a review of the `release` environment. Until then the macOS build hasn't started and can't read any signing secret. The Linux build needs no secrets and doesn't wait, but nothing is published until both have passed.

Nothing else starts it, apart from **Run workflow** on the Actions tab. A manual run builds the DMG and the Linux packages and keeps them as workflow artifacts; it publishes to the Release only when **publish** is checked and the run is started from a `v*` tag.

The `release` environment holds these secrets:

- `MAC_CERT_P12_BASE64`
- `MAC_CERT_PASSWORD`
- `APPLE_API_KEY_P8`
- `APPLE_API_KEY_ID`
- `APPLE_API_ISSUER`

### Connecting a phone

1. On the phone, open **Settings > Developer options > Wireless debugging** and turn it on.
2. Click **Start Session**.
   - A phone that's already paired with this Mac connects automatically, or you pick it from a list if there are several.
   - The first time, a pairing window opens. On the phone, tap **Pair device with QR code** and scan the code on screen with the scanner it opens (the Camera app treats it as a WiFi network), or use **Pair device with pairing code** and type the IP address, port and code into the **Pairing code** tab.
3. Browse, drag and drop. Click **End Session** when you're done.

The session stays up until you end it. If the phone drops off the network, the app reconnects on its own for up to two minutes; transfers that were running at the time fail and can be retried, and queued ones wait for the phone.

### Finder

- **Drop from Finder:** drag files or folders from Finder onto either pane, or onto a folder in it. The page uploads them to the local server, which keeps a temporary copy in its cache folder and then copies it into place with the same conflict handling, progress and cancel as any other transfer. `.DS_Store` and `._*` files are left out. Keep the tab open until each item shows **Queued** or later: closing or reloading it mid-upload fails those items, and you'll need to drop them again. Drops onto the Mac pane work without a phone connected.
- **Copying out to Finder:** browsers can't drag files out of a page into Finder (Firefox not at all, Chrome only one file at a time), so use **Download & Show in Finder** instead. Select items on the phone and choose it from the right-click menu or the toolbar. They're copied to your downloads folder, and Finder opens with them selected once the copy finishes. On the Mac pane, **Show in Finder** reveals the items where they are. Change the folder under **Downloads folder…** in the menu.

### Network drives (NAS)

- **When a share drops:** if a mounted network share (SMB, NFS and similar) stops answering, the app marks it offline instead of freezing. The Mac pane shows "<share> is offline, waiting for it to reconnect" and refreshes on its own when the share comes back. Other folders keep working.
- **Transfers wait:** transfers to or from that share show **Waiting for <share>**. When the share returns they start again from the beginning of the item. If it stays away for 30 minutes they fail, and you can retry them.
- **Remounts:** if macOS remounts the share at a new path (for example `/Volumes/Share-1`), open panes and waiting transfers follow it.
- **No Trash:** many shares have no Trash. If an item can't be moved to the Trash there, the app asks whether to delete it permanently.

Android turns Wireless debugging off when the phone switches WiFi networks. If Start Session can't find the phone, check that the toggle is still on.

## Linux

The Linux desktop app is new and hasn't had the same use as the macOS one. It's built for Ubuntu 22.04 or later, on x64 or arm64.

### Install

Download a package for your architecture from the [Releases page](https://github.com/PGMacDesign/PGMac-Android-Transfer/releases). To check a download, run `sha256sum <file>` and compare the result with the file's `SHA-256 (<file>): ...` line in the release notes.

**`.deb` (recommended):** download the `.deb` for your architecture (`amd64` or `arm64`), then install it:

```sh
sudo apt install ./pgmac-android-transfer_<version>_<arch>.deb
```

It appears in the app menu, and the `pgmac-android-transfer` command starts it. On Ubuntu 24.04 the package also installs an AppArmor profile, which Electron's sandbox needs there; on 22.04 none is needed.

**AppImage:** download `pgmac-android-transfer-<version>-<arch>.AppImage` (`x86_64` or `arm64`), make it executable and run it:

```sh
chmod +x pgmac-android-transfer-<version>-<arch>.AppImage
./pgmac-android-transfer-<version>-<arch>.AppImage
```

AppImages need libfuse2: `sudo apt install libfuse2` on Ubuntu 22.04, or `sudo apt install libfuse2t64` on 24.04. Ubuntu 24.04 restricts unprivileged user namespaces, and the AppImage has no AppArmor profile, so its launcher detects this and starts the app without Chromium's sandbox (it adds `--no-sandbox`). Use the `.deb` on 24.04 to keep the sandbox.

### adb on Linux

The app looks for `adb` on your `PATH`, in `$ANDROID_HOME/platform-tools` and `$ANDROID_SDK_ROOT/platform-tools`, and in `~/Android/Sdk/platform-tools`. You can also pick the file under **Settings…** (**Locate adb…** in the desktop app), or set `ADB_PATH` in `.env` for browser mode.

- **Google's platform tools (recommended, x64 only):** download them into `~/Android/Sdk`, where the app finds them:

  ```sh
  curl -fLO https://dl.google.com/android/repository/platform-tools-latest-linux.zip && mkdir -p ~/Android/Sdk && unzip -o platform-tools-latest-linux.zip -d ~/Android/Sdk
  ```

  The app checks `PATH` first, so if an older `adb` is already installed (for example Ubuntu's package), point the app at the new one under **Settings…**: **Locate adb…** in the desktop app, or in browser mode paste the full path that `realpath ~/Android/Sdk/platform-tools/adb` prints (the field doesn't expand `~`).

- **Ubuntu's package:** `sudo apt install adb`. Debian and Ubuntu build it without mDNS, so with it the app can't find the phone on the network or pair by QR code: pair with a code and connect by hand, as below. On Ubuntu 22.04 it can't pair over WiFi at all (it predates platform tools 30). It works over USB on any release. Google ships no arm64 Linux build, so on an arm64 computer this package (Ubuntu 24.04 or later) with code pairing is the WiFi route.

WiFi discovery and QR pairing need an adb built with mDNS, such as Google's platform tools, and the phone and the computer on the same network with mDNS not blocked between them. Without that, or if the phone isn't found:

1. Pair with **Pair a new device > Pairing code** (on Ubuntu 22.04 this needs Google's platform tools, since its `adb` package can't pair). With Ubuntu 24.04's `adb` the app then reports "Paired, but the phone did not show up for connecting".
2. Run `adb connect <IP>:<port>` with the address and port shown on the phone's main **Wireless debugging** screen (not the pairing dialog's port). With Google's platform tools, which aren't on your `PATH`, run `~/Android/Sdk/platform-tools/adb connect <IP>:<port>`.
3. Click **Start Session**.

Wireless debugging picks a new port each time it's turned on, so without mDNS run `adb connect` again after turning it off and on.

### USB

To use a phone over USB, install Android's udev rules and add yourself to the `plugdev` group:

```sh
sudo apt install android-sdk-platform-tools-common
sudo usermod -aG plugdev $USER
```

Log out and back in. On the phone, turn on **Developer options > USB debugging**, connect the cable, and accept the USB debugging prompt.

### Closing the window

On Linux, closing the window (the title bar button or Ctrl+W) asks "Quit PGMac Android Transfer?". If the app's server has already stopped (the window shows the startup error page), it quits without asking. **Quit** quits the app, and the prompt warns first when transfers in progress would be cancelled. **Cancel** keeps it open. On macOS the app keeps running after its window closes.

### Logs

**Help > Show Logs** opens the folder holding the log file, `main.log` (the previous 5 MB in `main.old.log`). On Linux it's `$XDG_STATE_HOME/pgmac-android-transfer/logs`, by default `~/.local/state/pgmac-android-transfer/logs`. On macOS it's `~/Library/Logs/PGMac Android Transfer`.

## Settings

**Settings…** in the menu sets the default device IP and the adb path. Leave a field empty to fall back to `DEFAULT_DEVICE_IP` or `ADB_PATH` from `.env`, and otherwise to choosing a device each time and finding adb automatically. In the desktop app, **Locate adb…** picks the file in a Finder dialog. Changes apply at once and are kept across restarts.

Browser mode keeps its settings where it always has; the desktop app keeps its own in its folder under `~/Library/Application Support`, starting from a copy of browser mode's the first time it runs.

## Configuration

Copy `.env.example` to `.env` and edit as needed. Every value is optional.

| Variable                   | Default | Purpose                                                                                             |
| -------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `PORT`                     | `4848`  | Port for the local UI (always bound to `127.0.0.1`)                                                 |
| `DEFAULT_DEVICE_IP`        | unset   | Your phone's IP. If it's found on the network, Start Session connects to it without asking          |
| `MAX_CONCURRENT_TRANSFERS` | `3`     | Starting number of parallel transfers (1 to 6; also adjustable in the UI)                           |
| `ADB_PATH`                 | unset   | Full path to `adb`. Otherwise `PATH`, `$ANDROID_HOME` and the default Android SDK location are used |
| `OPEN_BROWSER`             | `true`  | Open the browser on start                                                                           |

Giving the phone a reserved IP in your router makes `DEFAULT_DEVICE_IP` reliable.

## How it works

A small Node server runs `adb` on your behalf and serves the UI. The browser only sends paths; file contents go straight from `adb push`/`adb pull` to disk and never pass through the browser, so file size isn't limited by the browser.

- Each transfer writes to a hidden `.name.pgmac-partial` next to the destination and is renamed into place only when it finishes, so a cancelled or failed transfer never leaves a half-written file or destroys the file it was replacing.
- The server only answers requests addressed to `127.0.0.1`/`localhost` on its own port and refuses cross-site requests, so other web pages can't use it to read or change your files.
- Android has no Trash over ADB, so deleting on the phone is permanent; the app asks first.

See [docs/DESIGN.md](docs/DESIGN.md) for the full design and the invariants the tests check.

## Development

```sh
npm run dev          # API server with --watch plus the Vite dev server on :5173
npm test             # unit tests
npm run test:emulator  # end-to-end against the one attached device or emulator
npm run typecheck
npm run lint
npm run format
```

`test:emulator` copies test files to `/sdcard/Download/pgmac-it-*` on the attached device and removes them afterwards.

## Troubleshooting

- **"Android platform tools are required"**: install them with `brew install android-platform-tools` on macOS (on Linux see [adb on Linux](#adb-on-linux)), or set the adb path under **Settings…** (or `ADB_PATH`), then click **Check again**.
- **Start Session finds nothing**: confirm Wireless debugging is on and the phone and Mac are on the same network. Some routers block mDNS between devices; use **Pair a new device > Pairing code** in that case.
- **"Port 4848 is already in use"**: the app is probably already running. Open `http://127.0.0.1:4848`, or set a different `PORT`.
- **"macOS is blocking adb from your local network. Quit any tools using adb, run `adb kill-server && adb start-server` in Terminal, then try again."**: the unsigned desktop app has no Local Network permission, and macOS applies that to the adb daemon the app starts, so every phone address fails with `No route to host`. Quit Android Studio and anything else using adb, then restart the daemon from Terminal so it runs with Terminal's permission:

  ```sh
  adb kill-server && adb start-server
  ```

- **Can't see `Android/data`**: Android 11+ blocks other apps' private folders over ADB unless the phone is rooted.

## Roadmap

- Thumbnails, previews and search

## License

[MIT](LICENSE)

The app icon (`build/icon.png` and the sized copies in `build/icons/`) is not covered by the MIT license. It contains the PGMacDesign Tech Thaumaturge logo, which PGMacDesign Inc retains all rights to.

The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the [Creative Commons 3.0 Attribution License](https://creativecommons.org/licenses/by/3.0/). Android is a trademark of Google LLC.
