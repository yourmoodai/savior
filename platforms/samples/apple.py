"""Build unsigned device fixtures or locally runnable ad hoc store samples."""
import argparse
import os
from pathlib import Path
import plistlib
import subprocess

ROOT = Path(__file__).resolve().parents[2]
SRC = Path(__file__).resolve().parent
TARGETS = {
    "macos": ("macosx", "aarch64-apple-darwin", "arm64-apple-macosx14.0"),
    "simulator": ("iphonesimulator", "aarch64-apple-ios-sim", "arm64-apple-ios17.0-simulator"),
    "device": ("iphoneos", "aarch64-apple-ios", "arm64-apple-ios17.0"),
}


def build(target, mode):
    sdk, rust, swift = TARGETS[target]
    dest = ROOT / ".cache" / "samples" / target / mode
    app = dest / "Savior.app"
    bundle = app / "Contents" if target == "macos" else app
    binaries = bundle / "MacOS" if target == "macos" else bundle
    binaries.mkdir(parents=True, exist_ok=True)
    sdk_path = subprocess.check_output(["xcrun", "--sdk", sdk, "--show-sdk-path"], text=True).strip()
    args = ["-O"] if mode == "release" else ["-g"]
    subprocess.run(["rustup", "run", "1.100.0", "rustc", "--edition=2024", "--crate-type=staticlib", "--target", rust,
                    *args, SRC / "demo.rs", "-o", dest / "libdemo.a"],
                   env={**os.environ, "SDKROOT": sdk_path}, check=True)
    subprocess.run(["xcrun", "--sdk", sdk, "swiftc", "-parse-as-library", "-target", swift,
                    "-sdk", sdk_path, *args, "-import-objc-header", SRC / "demo.h", SRC / "Savior.swift",
                    dest / "libdemo.a", "-o", binaries / "Savior"], check=True)
    info = dict(CFBundleIdentifier="ai.yourmood.savior", CFBundleName="Savior",
                CFBundleExecutable="Savior", CFBundlePackageType="APPL", CFBundleVersion="1",
                CFBundleShortVersionString="0.1.0", CFBundleInfoDictionaryVersion="6.0")
    if target == "macos":
        info.update(LSMinimumSystemVersion="14.0", NSPrincipalClass="NSApplication")
    else:
        info.update(UIDeviceFamily=[1, 2], MinimumOSVersion="17.0", UILaunchScreen={},
                    CFBundleSupportedPlatforms=["iPhoneSimulator" if target == "simulator" else "iPhoneOS"])
    (bundle / "Info.plist").write_bytes(plistlib.dumps(info))
    if target != "device":
        flags = ["--entitlements", SRC / "sandbox.plist"] if target == "macos" else []
        subprocess.run(["codesign", "--force", "--sign", "-", "--timestamp=none", *flags, app], check=True)
        subprocess.run(["codesign", "--verify", "--strict", app], check=True)
    print(app)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("--mode", choices=("debug", "release"), default="release")
    options = parser.parse_args()
    build(options.target, options.mode)
