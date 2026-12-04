cask "medcontrol" do
  arch arm: "AppleSilicon", intel: "Intel"

  version "0.4.4"
  sha256 arm:   "043a1d685f0c0fdb26b9bf5ca911254b001424834fa31c50f37a95d761589e81",
         intel: "165127377715d2a373f294c2a33fe1d0d1a44cc55962f45c0d9016341e4613ad"

  url "https://github.com/kubokot-tech/med-control/releases/download/v#{version}/MedControl-macOS-#{arch}.dmg"
  name "MedControl"
  desc "Personal treatment history and lab results"
  homepage "https://github.com/kubokot-tech/med-control"

  auto_updates true
  depends_on macos: ">= :big_sur"

  app "MedControl.app"
end
