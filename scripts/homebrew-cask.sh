#!/usr/bin/env bash
# Generate the Homebrew cask from the two final, stapled release images.
set -euo pipefail
version=${1:?version required}
images=${2:?signed DMG directory required}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
digest() { shasum -a 256 "$images/MedControl-macOS-$1.dmg" | cut -d' ' -f1; }
arm=$(digest AppleSilicon)
intel=$(digest Intel)
cat <<CASK
cask "medcontrol" do
  arch arm: "AppleSilicon", intel: "Intel"

  version "$version"
  sha256 arm:   "$arm",
         intel: "$intel"

  url "https://github.com/kubokot-tech/med-control/releases/download/v#{version}/MedControl-macOS-#{arch}.dmg"
  name "MedControl"
  desc "Personal treatment history and lab results"
  homepage "https://github.com/kubokot-tech/med-control"

  auto_updates true
  depends_on macos: ">= :big_sur"

  app "MedControl.app"
end
CASK
