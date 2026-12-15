class AgySwitch < Formula
  desc "Zero-network, OS-keyring-backed multi-account switcher for Google Antigravity"
  homepage "https://github.com/ifelseboyxx/agy-switch"
  url "https://github.com/ifelseboyxx/agy-switch/releases/download/v0.2.0/agy-switch.mjs",
      using: :nounzip
  sha256 "6371bd086b5b4aeb98229250fa32ee8365179f3af67f4eebfb8e85dd66169ae9"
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
