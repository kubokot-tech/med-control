cask "medcontrol" do
  arch arm: "AppleSilicon", intel: "Intel"

  version "0.4.6"
  sha256 arm:   "6810b2683340ed76c6feafa8bca9ff28abedcbf0cf2818addbb78f7cc7da96df",
         intel: "01872f477b3598e86def792a6c8335d28fd30bf3e8806941b6e7913a76b9f781"

  url "https://github.com/kubokot-tech/med-control/releases/download/v#{version}/MedControl-macOS-#{arch}.dmg"
  name "MedControl"
  desc "Personal treatment history and lab results"
  homepage "https://github.com/kubokot-tech/med-control"

  auto_updates true
  depends_on macos: ">= :big_sur"

  app "MedControl.app"
end
