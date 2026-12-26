#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

# Keep the release, archive and published GitHub asset digest in sync.
release=autobuild-2026-12-25-12-42
build=ffmpeg-n9.1-60-g6e8d120833-linux64-gpl-9.1
sha256=b75c5db7d7af78463d7cf2ef577006f4b63c537eab4ce92a0404e26e87445a41
url="https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$release/$build.tar.xz"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
archive="$work/$build.tar.xz"

curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 3 --connect-timeout 15 --max-time 180 --output "$archive" "$url"
if command -v sha256sum >/dev/null 2>&1; then
  digest=$(sha256sum "$archive")
else
  digest=$(shasum -a 256 "$archive")
fi
if [ "${digest%% *}" != "$sha256" ]; then
  printf '%s\n' 'FFmpeg archive checksum mismatch.' >&2
  exit 1
fi
bsdtar -xf "$archive" -C "$work" "$build/bin/ffmpeg" "$build/LICENSE.txt"

mkdir -p vendor/ffmpeg
install -m 755 "$work/$build/bin/ffmpeg" vendor/ffmpeg/ffmpeg
install -m 644 "$work/$build/LICENSE.txt" vendor/ffmpeg/LICENSE.txt
printf 'Installed %s (SHA-256 verified)\n' "$build"
