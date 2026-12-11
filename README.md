# PGMac Android Transfer

Move files between your computer and an Android phone over WiFi, from a two-pane file manager. The phone is on the left, your computer is on the right, and you drag files between them. It runs on **macOS** and **Linux** (Ubuntu 22.04 or later).

It uses Android's built-in **Wireless debugging** (ADB), so nothing gets installed on the phone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/browse-dark.png">
  <img alt="The phone's camera folder on the left and a Pictures folder on the computer on the right" src="docs/screenshots/browse-light.png">
</picture>

## Features

- Browse the phone's shared storage (`/sdcard`) and your computer side by side
- Drag and drop files and folders in both directions, with multi-select
- Drop files and folders from Finder or your Linux file manager onto either pane
- **Download & Show in Finder** (**Download & Show in Files** on Linux) for phone items: copies them to your downloads folder and opens it with them selected (on Linux, where the file manager supports it)
- Parallel transfers (1 to 6 at once) with progress, speed, ETA, cancel and retry
- Conflict handling per batch: Replace, Keep both (`name (1).ext`) or Skip
- New folder, rename and delete on both sides (computer deletes go to the Trash)
- QR code or pairing-code setup for new phones, and automatic reconnect if the connection drops
- Battery level and free storage for the phone, free disk space for the computer
- Light and dark themes, compact or comfortable rows, full keyboard support

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/transfers-dark.png">
  <img alt="Three transfers from the phone in progress, with a progress bar for each" src="docs/screenshots/transfers-light.png">
</picture>

## Requirements

- An Android phone with **Developer options** enabled. Over WiFi (Wireless debugging) it needs Android 11 or later and the same network as the computer; over USB, Android 6 or later with **USB debugging** on
- Android platform tools (`adb`), installed as described for [macOS](#macos) or [Linux](#adb-on-linux)
- **macOS**, or **Linux**: Ubuntu 22.04 or later on x64, or Ubuntu 24.04 or later on arm64 for WiFi (arm64 on 22.04 works over USB only)
- To run from source instead of the desktop app: [Node.js](https://nodejs.org) 22.18 or newer

## macOS

### Install

Download the DMG (`pgmac-android-transfer-<version>-universal.dmg`, for Apple silicon and Intel) from the [Releases page](https://github.com/PGMacDesign/PGMac-Android-Transfer/releases), open it and drag the app to Applications. Release builds are signed and notarized, so they open with a double-click. To check a download, run `shasum -a 256 <file>` and compare the result with the file's `SHA-256 (<file>): ...` line in the release notes.

Install adb with [Homebrew](https://brew.sh):

```sh
brew install android-platform-tools
```

The app finds it in Homebrew's folders even when launched from the Dock. The first time the app looks for the phone, macOS asks to let it find devices on your local network: allow it, or discovery and pairing fail.

### Using the desktop app on macOS

- **Quitting:** Cmd+Q, or Quit in the menu. With transfers running or queued it asks first; confirming cancels them, removes their partial files and stops every transfer process before the app exits. Closing the window keeps the app running, as macOS apps do.
- **Drag out:** drag Mac-pane items out of the window onto Finder, the Desktop or another app, and they arrive as the real files. Phone items use **Download & Show in Finder**.
- **Settings** are kept in `~/Library/Application Support/pgmac-android-transfer`.
- **Logs** are in `~/Library/Logs/PGMac Android Transfer/main.log` (the previous 5 MB in `main.old.log`); **Help > Show Logs** reveals it in Finder.

### Network drives (NAS)

- **When a share drops:** if a mounted network share (SMB, NFS and similar) stops answering, the app marks it offline instead of freezing. The Mac pane shows "<share> is offline, waiting for it to reconnect" and refreshes on its own when the share comes back. Other folders keep working.
- **Transfers wait:** transfers to or from that share show **Waiting for <share>**. When the share returns they start again from the beginning of the item. If it stays away for 30 minutes they fail, and you can retry them.
- **Remounts:** if macOS remounts the share at a new path (for example `/Volumes/Share-1`), open panes and waiting transfers follow it.
- **No Trash:** many shares have no Trash. If an item can't be moved to the Trash there, the app asks whether to delete it permanently.

### Troubleshooting on macOS

- **"macOS is blocking adb from your local network"**: macOS applies the app's Local Network permission to the adb daemon the app starts, so without it every phone address fails with `No route to host`. Check **System Settings > Privacy & Security > Local Network** for the app. If an unsigned build started the daemon, quit Android Studio and anything else using adb, then restart the daemon from Terminal so it runs with Terminal's permission:

  ```sh
  adb kill-server && adb start-server
  ```

- **An unsigned build won't open:** builds from `npm run make` aren't signed. Right-click the app in Applications and choose **Open**, then **Open** again (on recent macOS versions you may instead need **Open Anyway** under **System Settings > Privacy & Security**). Later launches open normally.

## Linux

The Linux desktop app is newer than the macOS one. It's built for Ubuntu 22.04 or later, on x64 or arm64, and the `.deb` is tested on Pop!\_OS 24.04.

### Install

Download a package for your architecture from the [Releases page](https://github.com/PGMacDesign/PGMac-Android-Transfer/releases). To check a download, run `sha256sum <file>` and compare the result with the file's `SHA-256 (<file>): ...` line in the release notes.

**`.deb` (recommended):** download the `.deb` for your architecture (`amd64` or `arm64`), then install it:

```sh
sudo apt install ./pgmac-android-transfer_<version>_<arch>.deb
```

It appears in the app menu with its icon, and the `pgmac-android-transfer` command starts it. On Ubuntu 24.04 the package also installs an AppArmor profile, which Electron's sandbox needs there; on 22.04 none is needed.

**AppImage:** download `pgmac-android-transfer-<version>-<arch>.AppImage` (`x86_64` or `arm64`), make it executable and run it:

```sh
chmod +x pgmac-android-transfer-<version>-<arch>.AppImage
./pgmac-android-transfer-<version>-<arch>.AppImage
```

AppImages need libfuse2: `sudo apt install libfuse2` on Ubuntu 22.04, or `sudo apt install libfuse2t64` on 24.04. Ubuntu 24.04 restricts unprivileged user namespaces, and the AppImage has no AppArmor profile, so its launcher detects this and starts the app without Chromium's sandbox (it adds `--no-sandbox`). Use the `.deb` on 24.04 to keep the sandbox.

### adb on Linux

An adb you choose under **Settings…** (**Locate adb…** in the desktop app), or `ADB_PATH` in `.env` for browser mode, always comes first. Otherwise the app looks in `$ANDROID_HOME/platform-tools`, `$ANDROID_SDK_ROOT/platform-tools`, `~/Android/Sdk/platform-tools` and (x64) its own download folder before your `PATH`, so Google's platform tools there win over an older distribution `adb` in `/usr/bin`.

- **From the app (x64):** when adb is missing, or too old to pair, the app offers **Download Google's platform tools**. After you agree to Google's license, it downloads platform tools 37.0.3 from dl.google.com, checks the file against the size and checksum Google publishes, unpacks it into `~/.local/share/pgmac-android-transfer/platform-tools-37.0.3` (under `$XDG_DATA_HOME` instead, if that is set) and sets that adb as the adb path.

- **Google's platform tools (recommended, x64 only):** Google's "Android SDK Platform Tools" is a zip download, not an apt package ([download page](https://developer.android.com/tools/releases/platform-tools)). Download it into `~/Android/Sdk`, where the app finds it:

  ```sh
  curl -fLO https://dl.google.com/android/repository/platform-tools-latest-linux.zip && mkdir -p ~/Android/Sdk && unzip -o platform-tools-latest-linux.zip -d ~/Android/Sdk
  ```

  If an older `adb` is already installed (for example Ubuntu's package), you don't need to remove it: the app uses the one in `~/Android/Sdk` ahead of it. Quit and reopen the app after unpacking.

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

### Using the desktop app on Linux

- **Closing the window** (the title bar button or Ctrl+W) asks "Quit PGMac Android Transfer?". **Quit** quits the app, and the prompt warns first when transfers in progress would be cancelled. **Cancel** keeps it open. If the app's server has already stopped (the window shows the startup error page), it quits without asking.
- **Wording:** menus and buttons say **Files** and **computer** where macOS says Finder and Mac, and shortcuts use Ctrl.
- **Settings** are kept in `~/.config/pgmac-android-transfer`.
- **Logs** are in `$XDG_STATE_HOME/pgmac-android-transfer/logs/main.log`, by default `~/.local/state/pgmac-android-transfer/logs/main.log` (the previous 5 MB in `main.old.log`). **Help > Show Logs** opens the folder.
- **Network drives:** mounted shares that stop answering are marked offline and transfers to them wait, as on macOS (see [Network drives](#network-drives-nas)).

### Troubleshooting on Linux

- **"An older adb server is still running"** (or `error: unknown host service`): an adb server started earlier by an older adb, such as Ubuntu's package, is still running, and the newer adb the app uses talks to it instead of starting its own. Click **Restart adb server** in the pairing window and confirm, then pair again. Removing the old package (`sudo apt remove adb`) stops it coming back.
- **"This adb is too old to pair over WiFi"**: the `adb` found is older than platform tools 30 and has no `pair` command. Ubuntu 22.04's and Pop!\_OS 22.04's `adb` package (version 28) is one. On x64, install Google's platform tools into `~/Android/Sdk` as described in [adb on Linux](#adb-on-linux) and reopen the app: it uses that adb ahead of the old one on your `PATH`. If a path chosen under **Settings…** (or `ADB_PATH`, `$ANDROID_HOME` or `$ANDROID_SDK_ROOT`) still points at an old one, pick the new one under **Settings…**. On arm64 Google has no build: use Ubuntu 24.04 or later's `adb` package with code pairing (Ubuntu 22.04's can't pair over WiFi; use USB there). `adb version` shows which one you have.
- **"Could not reach the phone at that address"** right after the phone was found: the computer couldn't reach the phone's address, usually because a phone in WiFi power saving didn't answer the network lookup. The app retries for about 10 seconds; if it still fails, wake the phone, keep the Wireless debugging screen open and try again.
- **The phone is never found:** check that you're using an adb with mDNS (see [adb on Linux](#adb-on-linux)) and that the firewall or router isn't blocking mDNS. Otherwise pair with a code and run `adb connect` as described there.

## Connecting a phone

1. On the phone, open **Settings > Developer options > Wireless debugging** and turn it on.
2. Click **Start Session**.
   - A phone that's already paired with this computer connects automatically, or you pick it from a list if there are several.
   - The first time, a pairing window opens. On the phone, tap **Pair device with QR code** and scan the code on screen with the scanner it opens (the Camera app treats it as a WiFi network), or use **Pair device with pairing code** and type the IP address, port and code into the **Pairing code** tab.
3. Browse, drag and drop. Click **End Session** when you're done.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/pair-dark.png">
  <img alt="The Pair a new device window, showing a QR code and the steps to scan it" src="docs/screenshots/pair-light.png">
</picture>

The session stays up until you end it. If the phone drops off the network, the app reconnects on its own for up to two minutes; transfers that were running at the time fail and can be retried, and queued ones wait for the phone.

Android turns Wireless debugging off when the phone switches WiFi networks. If Start Session can't find the phone, check that the toggle is still on.

## Copying to and from your file manager

- **Drop in:** drag files or folders from Finder or your Linux file manager onto either pane, or onto a folder in it. They're copied into place with the same conflict handling, progress and cancel as any other transfer, and `.DS_Store` and `._*` files are left out. Drops onto the computer pane work without a phone connected.
  - In the desktop app the app gets the dropped items' paths and copies them directly.
  - In browser mode the page can't see paths, so it uploads the files to the local server, which keeps a temporary copy in its cache folder before copying it into place. Keep the tab open until each item shows **Queued** or later: closing or reloading it mid-upload fails those items, and you'll need to drop them again.
- **Copy out:** select phone items and choose **Download & Show in Finder** (**Download & Show in Files** on Linux) from the right-click menu or the toolbar. They're copied to your downloads folder, which opens once the copy finishes, with them selected (on Linux, where the file manager supports selecting items; otherwise the folder just opens). On the computer pane, **Show in Finder** (**Show in Files**) reveals the items where they are. Change the folder under **Downloads folder…** in the menu.

## Settings

**Settings…** in the menu sets the default device IP and the adb path. Leave a field empty to fall back to `DEFAULT_DEVICE_IP` or `ADB_PATH` from `.env`, and otherwise to choosing a device each time and finding adb automatically. In the desktop app, **Locate adb…** picks the file in a file dialog. Changes apply at once and are kept across restarts.

The desktop app keeps its settings in its own folder (see the [macOS](#using-the-desktop-app-on-macos) and [Linux](#using-the-desktop-app-on-linux) sections), starting from a copy of browser mode's settings the first time it runs. Browser mode keeps them in `~/.config/pgmac-transfer`.

## Running from source (browser mode)

On macOS or Linux:

```sh
git clone https://github.com/PGMacDesign/PGMac-Android-Transfer.git
cd PGMac-Android-Transfer
npm install
npm start
```

`npm start` builds the UI, starts the server on `http://127.0.0.1:4848` and opens it in your default browser. Stop it with Ctrl+C or **Quit server** in the menu. `npm run app` opens the same UI in the desktop app's window instead, on a free port of its own.

The page opens on a link ending in `#token=...`, a secret generated at each start that keeps other programs and other accounts on your computer out of the API. With `OPEN_BROWSER=0`, open the link printed in the terminal.

Browsers can't drag files out of a page into a file manager (Firefox not at all, Chrome only one file at a time), so in browser mode copy phone items out with **Download & Show in Finder** (**Download & Show in Files** on Linux).

### Configuration

Copy `.env.example` to `.env` and edit as needed. Every value is optional.

| Variable                   | Default | Purpose                                                                                             |
| -------------------------- | ------- | --------------------------------------------------------------------------------------------------- |
| `PORT`                     | `4848`  | Port for the local UI (always bound to `127.0.0.1`)                                                 |
| `DEFAULT_DEVICE_IP`        | unset   | Your phone's IP. If it's found on the network, Start Session connects to it without asking          |
| `MAX_CONCURRENT_TRANSFERS` | `3`     | Starting number of parallel transfers (1 to 6; also adjustable in the UI)                           |
| `ADB_PATH`                 | unset   | Full path to `adb`. Otherwise `PATH`, `$ANDROID_HOME` and the default Android SDK location are used |
| `OPEN_BROWSER`             | `true`  | Open the browser on start                                                                           |

Giving the phone a reserved IP in your router makes `DEFAULT_DEVICE_IP` reliable.

## Troubleshooting

See also the [macOS](#troubleshooting-on-macos) and [Linux](#troubleshooting-on-linux) sections.

- **"Android platform tools are required"**: install adb ([macOS](#macos), [Linux](#adb-on-linux)), or set the adb path under **Settings…** (or `ADB_PATH`), then click **Check again**.
- **Start Session finds nothing**: confirm Wireless debugging is on and the phone and computer are on the same network. Some routers block mDNS between devices. In that case pair with **Pair a new device > Pairing code**, then run `adb connect <IP>:<port>` with the address and port on the phone's main **Wireless debugging** screen (not the pairing dialog's), and click **Start Session**.
- **"Port 4848 is already in use"** (browser mode): the server is probably already running. Open the `#token=` link it printed in its terminal (a bare `http://127.0.0.1:4848` has no token and can't reach the API), or set a different `PORT`.
- **Can't see `Android/data`**: Android 11+ blocks other apps' private folders over ADB unless the phone is rooted.

## How it works

A small Node server runs `adb` on your behalf and serves the UI. For transfers between the panes, and for drops in the desktop app, the page only sends paths: file contents go straight from `adb push`/`adb pull` to disk and never pass through the page, so file size isn't limited by the browser. Only browser-mode drops from a file manager upload file contents, as described under [Copying to and from your file manager](#copying-to-and-from-your-file-manager).

- Each transfer writes to a hidden `.name.pgmac-partial` next to the destination and is renamed into place only when it finishes, so a cancelled or failed transfer never leaves a half-written file or destroys the file it was replacing.
- The server only answers requests addressed to `127.0.0.1`/`localhost` on its own port and refuses cross-site requests, so other web pages can't use it to read or change your files.
- Android has no Trash over ADB, so deleting on the phone is permanent; the app asks first.
- The app restarts the adb daemon (`adb kill-server`) only when you click **Restart adb server** and confirm, since other tools may share it. It never does so while a phone is connected or transfers are running.

See [docs/DESIGN.md](docs/DESIGN.md) for the full design and the invariants the tests check.

## Development

```sh
npm run dev          # API server with --watch plus the Vite dev server on :5173
npm test             # unit tests
npm run test:emulator  # end-to-end against the one attached device or emulator
npm run typecheck
npm run lint
npm run format
npm run screenshots  # regenerate the README screenshots
```

`test:emulator` copies test files to `/sdcard/Download/pgmac-it-*` on the attached device and removes them afterwards.

`npm run screenshots` drives the real UI in a headless browser against a made-up phone and a temporary demo home folder (`scripts/screenshots/demo.ts`), so the images never show files, paths or devices from your computer. It writes light and dark versions to `docs/screenshots/`. It needs Playwright's headless browser once: `npx playwright install --only-shell chromium`.

### Building the desktop app

```sh
npm run make        # macOS: universal DMG in release/ (needs macOS)
npm run make:linux  # Linux: .deb and AppImage in release/ (run on Linux)
```

`npm run make` builds an unsigned app; see [Troubleshooting on macOS](#troubleshooting-on-macos) to open it.

#### Signed macOS builds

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

## Roadmap

- Thumbnails, previews and search

## License

[MIT](LICENSE)

The app icon (`build/icon.png` and the sized copies in `build/icons/`) is not covered by the MIT license. It contains the PGMacDesign Tech Thaumaturge logo, which PGMacDesign Inc retains all rights to.

The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the [Creative Commons 3.0 Attribution License](https://creativecommons.org/licenses/by/3.0/). Android is a trademark of Google LLC.
