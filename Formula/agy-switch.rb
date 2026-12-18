class AgySwitch < Formula
  desc "Zero-network, OS-keyring-backed multi-account switcher for Google Antigravity"
  homepage "https://github.com/ifelseboyxx/agy-switch"
  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.4.0/agy-switch.mjs",
      using: :nounzip
  sha256 "4470edd933cbc949b1487f1440b37bbb0376c782d09ac720d74681506fd198f6"
  license "MIT"

  depends_on "node"

  def install
    libexec.install "agy-switch.mjs" => "cli.mjs"
    (bin/"agy-switch").write <<~EOS
      #!/bin/sh
      exec "#{formula_opt_bin("node")}/node" "#{libexec}/cli.mjs" "$@"
    EOS
  end

  test do
    assert_match "agy-switch #{version}", shell_output("#{bin}/agy-switch --version")
  end
end
