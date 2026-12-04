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
lipo -verify_arch "$cpu" "$app/Contents/MacOS/medcontrol"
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
tar -czf "$package" -C "$work/stage" MedControl.app
desktop/node_modules/.bin/tauri signer sign --app-version "$version" "$package" >/dev/null
test -s "$package.sig"
mv "$work/$image" "dist/$image"
