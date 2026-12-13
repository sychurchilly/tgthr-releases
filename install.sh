#!/bin/sh
# Installs TGTHR on macOS or Linux.
#
#   curl -fsSL https://tgthrapp.com/install.sh | sh
#
# Finds the newest TGTHR release, downloads the build for this computer, verifies the SHA-256
# checksum recorded on the release, and puts the app in place:
#   macOS: /Applications/TGTHR.app (falling back to ~/Applications/TGTHR.app if protected)
#   Linux: ~/.local/bin/TGTHR.AppImage, with an entry in the applications menu

set -eu
repo="sychurchilly/tgthr-releases"

say() { printf '%s\n' "$*"; }
fail() { printf 'TGTHR was not installed: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || fail "this script needs '$1', which was not found."; }
need curl

os="${TGTHR_INSTALL_OS:-$(uname -s)}"
machine="${TGTHR_INSTALL_ARCH:-$(uname -m)}"
case "$os" in
  Darwin)
    if [ -z "${TGTHR_INSTALL_ARCH:-}" ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then machine="arm64"; fi
    case "$machine" in arm64|aarch64) part="mac-arm64.dmg" ;; x86_64) part="mac-x64.dmg" ;; *) fail "unsupported Mac processor '$machine'." ;; esac ;;
  Linux)
    case "$machine" in x86_64|amd64) part="linux-x86_64.AppImage" ;; *) fail "there is no Linux build for '$machine' yet (only 64-bit Intel/AMD)." ;; esac ;;
  *) fail "this script is for macOS and Linux. On Windows, run: irm https://tgthrapp.com/install.ps1 | iex" ;;
esac

say "Looking for the newest TGTHR release..."
info="$(curl -sSL -H 'Accept: application/vnd.github+json' -H 'User-Agent: tgthr-install' "https://api.github.com/repos/$repo/releases/latest")" \
  || fail "could not reach the release server. Check the internet connection and try again."
case "$info" in
  *'"tag_name"'*) ;;
  *'rate limit'*) fail "GitHub is limiting requests from this network right now. Try again in a few minutes." ;;
  *) fail "Could not read the release list. Try again in a few minutes." ;;
esac

found="$(printf '%s\n' "$info" | tr ',' '\n' | awk -v part="$part" '
  /"name":/ { n = $0; sub(/.*"name": *"/, "", n); sub(/".*/, "", n) }
  /"digest":/ { d = $0; sub(/.*"digest": *"?/, "", d); sub(/"?,? *$/, "", d) }
  /"browser_download_url":/ {
    u = $0; sub(/.*"browser_download_url": *"/, "", u); sub(/".*/, "", u)
    if (length(n) >= length(part) && substr(n, length(n) - length(part) + 1) == part) { print n; print d; print u; exit }
    d = ""
  }')"
name="$(printf '%s\n' "$found" | sed -n 1p)"
digest="$(printf '%s\n' "$found" | sed -n 2p)"
url="$(printf '%s\n' "$found" | sed -n 3p)"
[ -n "$url" ] || fail "the newest release has no file for this computer yet ($part). If it was published in the last few minutes, try again shortly."

work="$(mktemp -d 2>/dev/null || mktemp -d -t tgthr)"
mounted=""
cleanup() { [ -n "$mounted" ] && { hdiutil detach "$mounted" -quiet >/dev/null 2>&1 || hdiutil detach "$mounted" -force -quiet >/dev/null 2>&1 || true; }; rm -rf "$work"; }
trap cleanup EXIT INT TERM
file="$work/$name"

say "Downloading $name..."
curl -fL --retry 3 --progress-bar -o "$file" "$url" || fail "the download did not finish. Run the command again."

want="${digest#sha256:}"
if [ "$want" != "$digest" ] && [ ${#want} -eq 64 ]; then
  if command -v sha256sum >/dev/null 2>&1; then got="$(sha256sum "$file" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then got="$(shasum -a 256 "$file" | awk '{print $1}')"
  else got=""; fi
  if [ -n "$got" ]; then
    [ "$got" = "$want" ] || fail "the download does not match the published file, so it was not installed. Run the command again."
    say "Download checked against the published file."
  fi
fi

if [ -n "${TGTHR_INSTALL_DRYRUN:-}" ]; then say "Dry run: $name was downloaded and checked, and nothing was installed."; exit 0; fi

if [ "$os" = "Darwin" ]; then
  if pgrep -x TGTHR >/dev/null 2>&1; then
    say "Closing running TGTHR instance..."
    osascript -e 'tell application id "local.spark.ide" to quit' >/dev/null 2>&1 || true
    sleep 1
    pkill -x TGTHR >/dev/null 2>&1 || true
  fi
  mounted="$(hdiutil attach "$file" -nobrowse -readonly | sed -n 's/.*\(\/Volumes\/.*\)$/\1/p' | head -n 1)"
  [ -n "$mounted" ] && [ -d "$mounted/TGTHR.app" ] || fail "the disk image could not be opened."

  install_mac_to() {
    target_dir="$1"
    mkdir -p "$target_dir" 2>/dev/null || return 1
    target_app="$target_dir/TGTHR.app"
    if [ -d "$target_app" ]; then
      rm -rf "$target_app" 2>/dev/null || true
      if [ -d "$target_app" ]; then
        osascript -e "tell application \"Finder\" to delete POSIX file \"$target_app\"" >/dev/null 2>&1 || true
      fi
      [ ! -d "$target_app" ] || return 1
    fi
    /usr/bin/ditto "$mounted/TGTHR.app" "$target_app" 2>/dev/null || return 1
    xattr -cr "$target_app" >/dev/null 2>&1 || true
    codesign --force --deep --sign - "$target_app" >/dev/null 2>&1 || true
    return 0
  }

  dest="/Applications"
  if ! install_mac_to "/Applications"; then
    dest="$HOME/Applications"
    install_mac_to "$dest" || fail "could not copy TGTHR.app to /Applications or ~/Applications."
    if [ -d "/Applications/TGTHR.app" ]; then
      say "Note: macOS App Management protected /Applications/TGTHR.app, so the newest TGTHR was installed in $dest/TGTHR.app."
    fi
  fi

  for oldapp in "/Applications/Spark.app" "$HOME/Applications/Spark.app"; do
    if [ -d "$oldapp" ] && [ "$(defaults read "$oldapp/Contents/Info" CFBundleIdentifier 2>/dev/null || true)" = "local.spark.ide" ]; then rm -rf "$oldapp" 2>/dev/null || true; fi
  done
  say "Done. TGTHR is installed in $dest/TGTHR.app."
  if [ -z "${CI:-}" ] && [ -z "${TGTHR_NO_LAUNCH:-}" ]; then
    open "$dest/TGTHR.app" >/dev/null 2>&1 || true
  fi
else
  bin="$HOME/.local/bin"
  apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
  mkdir -p "$bin" "$apps"
  mv -f "$file" "$bin/TGTHR.AppImage"
  chmod +x "$bin/TGTHR.AppImage"
  icons="${XDG_DATA_HOME:-$HOME/.local/share}/icons"
  mkdir -p "$icons"
  curl -fsSL -o "$icons/tgthr.png" "https://raw.githubusercontent.com/$repo/main/assets/icon-256.png" 2>/dev/null || rm -f "$icons/tgthr.png"
  flags=""
  if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = "1" ]; then flags=" --no-sandbox"; fi
  cat > "$apps/tgthr.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=TGTHR
Comment=Code editor with optional AI modes
Exec="$bin/TGTHR.AppImage"$flags %U
Icon=$icons/tgthr.png
Terminal=false
Categories=Development;IDE;
StartupWMClass=TGTHR
EOF
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$apps" >/dev/null 2>&1 || true
  say "Done. TGTHR is in your applications menu, or run: $bin/TGTHR.AppImage$flags"
  say "If it does not start, your system may need the 'libfuse2' package."
fi
