cask "medcontrol" do
  arch arm: "AppleSilicon", intel: "Intel"

  version "0.4.5"
  sha256 arm:   "503638ba26fb0219692dde27730f0f3e64958cd5129222b1e99229bd4e940465",
         intel: "ae00c9679dc937d105604624249431149b1e205663a926164e2a9461b0d54b5a"

  url "https://github.com/kubokot-tech/med-control/releases/download/v#{version}/MedControl-macOS-#{arch}.dmg"
  name "MedControl"
  desc "Personal treatment history and lab results"
  homepage "https://github.com/kubokot-tech/med-control"

  auto_updates true
  depends_on macos: ">= :big_sur"

  app "MedControl.app"
end
