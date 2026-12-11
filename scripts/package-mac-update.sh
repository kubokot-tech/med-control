#!/usr/bin/env bash
# On a hosted Mac, derive the updater archive from the notarized public DMG.
set -euo pipefail
version=${1:?version required}
arch=${2:?architecture required}
case "$arch" in
  aarch64-apple-darwin) name=AppleSilicon; cpu=arm64; cask_arch=arm ;;
  x86_64-apple-darwin) name=Intel; cpu=x86_64; cask_arch=intel ;;
  *) exit 2 ;;
esac
image="MedControl-macOS-$name.dmg"
repo=kubokot-tech/med-control
mkdir -p dist
work=$(mktemp -d)
mount="$work/mount"
mkdir "$mount" "$work/stage"
trap 'hdiutil detach "$mount" >/dev/null 2>&1 || true; rm -rf "$work"' EXIT
# Publication and the tag job start together. The publisher stages the two images.
for ((attempt=1; attempt<=40; attempt++)); do
  if gh release download "v$version" --repo "$repo" --pattern "$image" --dir "$work" --clobber; then break; fi
  if [[ $attempt == 40 ]]; then exit 1; fi
  sleep 15
done
digest=$(shasum -a 256 "$work/$image" | cut -d' ' -f1)
grep -Eq "${cask_arch}:[[:space:]]+\"$digest\"" Casks/medcontrol.rb
xcrun stapler validate "$work/$image"
hdiutil attach -nobrowse -readonly -mountpoint "$mount" "$work/$image"
app="$work/stage/MedControl.app"
ditto "$mount/MedControl.app" "$app"
hdiutil detach "$mount"
[[ $(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist") == "$version" ]]
lipo "$app/Contents/MacOS/medcontrol" -verify_arch "$cpu"
xcrun stapler staple "$app"
xcrun stapler validate "$app"
codesign --verify --deep --strict "$app"
spctl --assess --type execute --verbose=2 "$app"
# Exercise the tag's cask on its native CPU, including the public URL and SHA-256.
[[ $(uname -m) == "$cpu" ]]
mkdir "$work/Applications"
export HOMEBREW_NO_AUTO_UPDATE=1
brew tap kubokot-tech/med-control "file://$GITHUB_WORKSPACE"
brew install --cask --appdir="$work/Applications" kubokot-tech/med-control/medcontrol
installed="$work/Applications/MedControl.app"
[[ $(plutil -extract CFBundleShortVersionString raw "$installed/Contents/Info.plist") == "$version" ]]
spctl --assess --type execute --verbose=2 "$installed"
package="dist/MedControl-macOS-$name.app.tar.gz"
# AppleDouble sidecars collide with the destination directory when Tauri
# strips the first path component. Exercise the archived app before signing.
COPYFILE_DISABLE=1 tar --no-mac-metadata --exclude '._*' -czf "$package" -C "$work/stage" MedControl.app
python3 - "$package" <<'PYTHON'
import sys
import tarfile
from pathlib import PurePosixPath

with tarfile.open(sys.argv[1], "r|gz") as archive:
    for member in archive:
        parts = PurePosixPath(member.name).parts
        if (not parts or parts[0] != "MedControl.app"
                or (len(parts) == 1 and not member.isdir())
                or any(p.startswith("._") or p == ".." for p in parts)):
            sys.exit(f"Invalid updater archive member: {member.name}")
PYTHON
restored="$work/restored/MedControl.app"
mkdir -p "$restored"
tar -xzf "$package" --strip-components 1 -C "$restored"
codesign --verify --deep --strict "$restored"
xcrun stapler validate "$restored"
spctl --assess --type execute --verbose=2 "$restored"
desktop/node_modules/.bin/tauri signer sign --app-version "$version" "$package" >/dev/null
test -s "$package.sig"
mv "$work/$image" "dist/$image"
