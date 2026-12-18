"""Validate one release version across the plugin, npm, and Rust workspace."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tomllib

from configure_github import gh_api


SEMVER = re.compile(
    r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
)


def development_version(value):
    return re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-dev\.[1-9][0-9]*", value) is not None


def beta_version(value):
    return re.fullmatch(r'(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)-beta\.[1-9][0-9]*', value) is not None


def parse_version(value):
    match = SEMVER.fullmatch(value)
    if match is None:
        raise ValueError("invalid semver version")
    prerelease = match[4]
    identifiers = []
    for part in prerelease.split(".") if prerelease else []:
        if part.isascii() and part.isdecimal():
            if len(part) > 1 and part.startswith("0"):
                raise ValueError("invalid numeric prerelease identifier")
            identifiers.append((0, int(part)))
        else:
            identifiers.append((1, part))
    return tuple(int(match[i]) for i in (1, 2, 3)), prerelease is None, tuple(identifiers)


def release_workflow(tag):
    """Match the release workflow filters after validating the full SemVer tag."""
    if not tag.startswith('v'):
        return None
    version = tag[1:]
    try:
        parse_version(version)
    except ValueError:
        return None
    if development_version(version):
        return '.github/workflows/development-release.yml'
    if '-beta.' in version or '-dev.' in version:
        return None
    return '.github/workflows/release.yml'


def release_version(root):
    package = json.loads((root / "package.json").read_text())
    version = package["version"]
    parse_version(version)
    lock = json.loads((root / "package-lock.json").read_text())
    cargo = tomllib.loads((root / "Cargo.toml").read_text())
    plugin = json.loads((root / ".claude-plugin/plugin.json").read_text())
    versions = [lock["version"], lock["packages"][""]["version"],
                cargo["workspace"]["package"]["version"], plugin["version"]]
    lock_packages = tomllib.loads((root / "Cargo.lock").read_text())["package"]
    for member in cargo["workspace"]["members"]:
        manifest = tomllib.loads((root / member / "Cargo.toml").read_text())["package"]
        if manifest.get("version") != {"workspace": True}:
            continue
        matches = [p["version"] for p in lock_packages
                   if p["name"] == manifest["name"] and "source" not in p]
        if len(matches) != 1:
            raise ValueError("workspace package missing or ambiguous in cargo lockfile")
        versions.extend(matches)
    if any(value != version for value in versions):
        raise ValueError("release versions disagree")
    return version


def validate_tag(root, ref, sha):
    version = release_version(root)
    if ref != f"refs/tags/v{version}":
        raise ValueError("release tag/version mismatch")
    if not re.fullmatch(r"[0-9a-f]{40}", sha):
        raise ValueError("invalid release revision")
    tag_sha = subprocess.check_output(
        ["git", "rev-parse", f"{ref}^{{commit}}"], cwd=root, text=True).strip()
    head = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=root, text=True).strip()
    if tag_sha != sha or head != sha:
        raise ValueError("release tag/revision mismatch")
    subprocess.run(["git", "merge-base", "--is-ancestor", sha, "origin/main"],
                   cwd=root, check=True)
    return version


def require_qualified_main(repository, revision, api=gh_api):
    if not re.fullmatch(r'[0-9a-f]{40}', revision):
        raise ValueError('invalid release revision')
    prefix = f'repos/{repository}/actions'
    runs = api(f'{prefix}/workflows/qualification.yml/runs?branch=main&head_sha={revision}&event=push&per_page=1')
    for run in runs['workflow_runs']:
        if (run['head_sha'] != revision or run['head_branch'] != 'main' or run['event'] != 'push'
                or run['repository']['full_name'] != repository or run['conclusion'] != 'success'):
            continue
        endpoint = f"{prefix}/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100"
        completed = set()
        page = 1
        while True:
            jobs = api(endpoint + f'&page={page}')['jobs']
            completed.update(job['name'] for job in jobs if job['conclusion'] == 'success')
            if {'package', 'qualification'} <= completed:
                return
            if len(jobs) < 100:
                break
            page += 1
    raise ValueError(f'main release qualification must pass for {revision} before publication')


def reject_existing_release(repository, version):
    pages = json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{repository}/releases", "--paginate", "--slurp"], text=True))
    if any(release["tag_name"] == f"v{version}" for page in pages for release in page):
        raise ValueError("release already exists; published assets are immutable")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag", action="store_true")
    args = parser.parse_args()
    root = Path.cwd()
    version = (validate_tag(root, os.environ.get("GITHUB_REF", ""),
                            os.environ.get("GITHUB_SHA", ""))
               if args.tag else release_version(root))
    if args.tag:
        require_qualified_main(os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"])
        reject_existing_release(os.environ["GITHUB_REPOSITORY"], version)
    print(f"version={version}")


if __name__ == "__main__":
    main()
