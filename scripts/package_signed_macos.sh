#!/usr/bin/env bash
# ключ подписи остаётся на Mac разработчика. В Actions проверяем пакет и собираем образ заново.
set -euo pipefail
version=${1:?версия}
parts=${2:?папка с частями образа}
out=${3:?папка выпуска}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
python=${PYTHON:-python3}
tmp=$(mktemp -d)
mount="$tmp/volume"
cleanup() {
  if [[ -d "$mount/Докки.app" ]]; then
    hdiutil detach "$mount" || return 1
  fi
  rm -f "$tmp/source.dmg"
  rmdir "$mount" "$tmp" 2>/dev/null || true
}
trap cleanup EXIT
cat "$parts"/part-??? > "$tmp/source.dmg"
[[ "$(shasum -a 256 "$tmp/source.dmg" | cut -d' ' -f1)" == "$(cat "$parts/sha256")" ]]
mkdir "$mount" "$out"
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$mount" "$tmp/source.dmg"
app="$mount/Докки.app"
[[ -d "$app" && ! -L "$app" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")" == "$version" ]]
[[ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$app/Contents/Info.plist")" == "$version" ]]
base="Dokky-$version-macOS-arm64"
"$python" scripts/build_macos_dmg.py "$app" --output "$out/$base.dmg"
jq -e --arg v "$version" '.app_version == $v and .architecture == "arm64" and .update_compatible == true and .ad_hoc_signed == false' "$out/$base.json"
awk '/^# / && ++n == 2 {exit} {print}' CHANGELOG.md > "$out/RELEASE_NOTES-$version.md"
grep -Fq "# Докки $version " "$out/RELEASE_NOTES-$version.md"
(cd "$out" && shasum -a 256 "$base.dmg" > SHA256SUMS-macos.txt)
