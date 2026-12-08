class AgySwitch < Formula
  desc "Zero-network, OS-keyring-backed multi-account switcher for Google Antigravity"
  homepage "https://github.com/ifelseboyxx/agy-switch"
  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.1.1/agy-switch.mjs",
      using: :nounzip
  version "0.1.1"
  sha256 "cde16e4ba0c335028419e3b006e475632ada094f016f2999e3dae9560fad1b24"
  license "MIT"

  depends_on "node"

  def install
    libexec.install "agy-switch.mjs" => "cli.mjs"
    (bin/"agy-switch").write <<~EOS
      #!/bin/sh
      exec "#{Formula["node"].opt_bin}/node" "#{libexec}/cli.mjs" "$@"
    EOS
  end

  test do
    assert_match "agy-switch #{version}", shell_output("#{bin}/agy-switch --version")
  end
end
