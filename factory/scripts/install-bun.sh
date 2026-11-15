#!/usr/bin/env bash
set -euo pipefail

BUN_VERSION="1.4.5"

sha256_of_archive() {
  case "$1" in
    bun-linux-x64.zip) echo "94559b3b528995a49452f9f2404cec74f2efd7d06e0a000a8cd214b02c3666eb" ;;
    bun-linux-aarch64.zip) echo "18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84" ;;
  esac
}

main() {
  local repo_root tools_dir bun
  repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
  tools_dir="$repo_root/.tools"
  bun="$tools_dir/bun/bun"

  if [ -x "$bun" ] && [ "$("$bun" --version)" = "$BUN_VERSION" ]; then
    echo "Bun $BUN_VERSION is installed: $bun"
    return
  fi

  local archive_name expected_sum archive downloaded=""
  archive_name="$(archive_name_for_this_machine)"
  expected_sum="$(sha256_of_archive "$archive_name")"

  mkdir -p "$tools_dir"
  if [ -n "${BUN_ARCHIVE:-}" ]; then
    archive="$BUN_ARCHIVE"
    [ -f "$archive" ] || fail "BUN_ARCHIVE is not a file: $archive"
  else
    archive="$tools_dir/bun.zip"
    downloaded="$archive"
    curl -fsSL -o "$archive" \
      "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/$archive_name"
  fi

  local actual_sum
  actual_sum="$(sha256sum "$archive" | cut -d ' ' -f 1)"
  if [ "$actual_sum" != "$expected_sum" ]; then
    [ -z "$downloaded" ] || rm -f "$downloaded"
    fail "SHA-256 mismatch for $archive ($archive_name $BUN_VERSION): expected $expected_sum, got $actual_sum"
  fi

  local unpacked="$tools_dir/${archive_name%.zip}"
  rm -rf "$unpacked" "$tools_dir/bun"
  unzip -q -o "$archive" -d "$tools_dir"
  mv "$unpacked" "$tools_dir/bun"
  [ -z "$downloaded" ] || rm -f "$downloaded"

  local installed_version
  installed_version="$("$bun" --version)"
  [ "$installed_version" = "$BUN_VERSION" ] ||
    fail "$bun reports version $installed_version; expected $BUN_VERSION"
  echo "Installed Bun $BUN_VERSION: $bun"
}

archive_name_for_this_machine() {
  local system machine
  system="$(uname -s)"
  machine="$(uname -m)"
  [ "$system" = "Linux" ] || fail "unsupported system '$system'; supported: Linux"
  case "$machine" in
    x86_64) echo "bun-linux-x64.zip" ;;
    aarch64) echo "bun-linux-aarch64.zip" ;;
    *) fail "unsupported machine '$machine'; supported: x86_64, aarch64" ;;
  esac
}

fail() {
  echo "install-bun: $*" >&2
  exit 1
}

main
