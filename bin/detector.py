"""Materialize the pinned delivery detector and verify every byte used by CI."""

import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import urlsplit

CATALOG = Path(__file__).resolve().parents[1] / "models/catalog.json"
DEFAULT = Path(".cache/models/mudes-en-base")
DOWNLOAD_TIMEOUT = 20 * 60  # Seconds per artifact.


def detector(catalog: Path) -> dict:
    data = json.loads(catalog.read_text())
    if not isinstance(data, dict) or type(data.get("schema_version")) is not int or not isinstance(data.get("models"), list):
        raise ValueError("invalid_model_catalog")
    models = data["models"]
    if not all(isinstance(model, dict) and isinstance(model.get("id"), str) for model in models):
        raise ValueError("invalid_model_catalog")
    if data["schema_version"] != 1 or len({m["id"] for m in models}) != len(models):
        raise ValueError("invalid_model_catalog")
    ids = {m["id"] for m in models}
    if not {"mudes/en-base", "Qwen/Qwen3-4B-Instruct-2507", "google/gemma-4-12B-it"} <= ids:
        raise ValueError("invalid_model_catalog")
    for model in models:
        scope = model.get("scope")
        if not isinstance(scope, dict) or not isinstance(model.get("provenance"), dict):
            raise ValueError("invalid_model_catalog")
        if not all(isinstance(items, list) and items for items in
                   (model.get("roles"), model.get("artifacts"), scope.get("allowed"), scope.get("prohibited"))):
            raise ValueError("invalid_model_catalog")
        roles = model["roles"]
        provenance = model["provenance"]
        prohibited = scope["prohibited"]
        if (not all(model.get(key) for key in ("display_name", "publisher", "task", "artifacts"))
                or model["license"] != "Apache-2.0" or model["distribution"] != "explicit_local_download"
                or any(role not in ("delivery_detector", "local_judge", "cross_model_judge") for role in roles)
                or not model["scope"]["allowed"] or not all(item in prohibited for item in ("provider_policy_enforcement", "certification"))
                or "local_judge" in roles and "delivery_detector" not in prohibited
                or not all(provenance.get(key) for key in ("upstream_url", "upstream_revision", "license_url"))):
            raise ValueError("invalid_model_catalog")
        for artifact in model["artifacts"]:
            if (not isinstance(artifact, dict) or not isinstance(artifact.get("file"), str)
                    or not isinstance(artifact.get("sha256"), str) or not re.fullmatch("[a-f0-9]{64}", artifact["sha256"])):
                raise ValueError("invalid_model_catalog")
    selected = [m for m in models if "delivery_detector" in m["roles"]]
    if len(selected) != 1 or selected[0]["id"] != "mudes/en-base":
        raise ValueError("invalid_model_catalog")
    return selected[0]


def matches(path: Path, expected: str) -> bool:
    if not path.is_file() or path.is_symlink():
        return False
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):  # 1 MiB
            digest.update(chunk)
    return digest.hexdigest() == expected


def fetch_file(url: str, partial: Path) -> None:
    # The parent enforces one elapsed deadline, including DNS, headers and a slow response body.
    subprocess.run([sys.executable, "-I", str(Path(__file__).with_name("detector_transfer.py")),
                    url, str(partial)], check=True, timeout=DOWNLOAD_TIMEOUT)


def materialize(directory: Path, *, download: bool, catalog: Path = CATALOG) -> None:
    model = detector(catalog)
    provenance = model["provenance"]
    url, revision = provenance["upstream_url"], provenance["upstream_revision"]
    if urlsplit(url).scheme != "https" or not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("invalid_model_provenance")
    expected_files = [artifact["file"] for artifact in model["artifacts"]]
    if len(set(expected_files)) != len(expected_files):
        raise ValueError("duplicate_model_filename")
    if not download:
        if not directory.is_dir() or {item.name for item in directory.iterdir()} != set(expected_files):
            raise ValueError("unexpected_model_files")
    else:
        directory.mkdir(parents=True, exist_ok=True)
    for artifact in model["artifacts"]:
        name, expected = artifact["file"], artifact["sha256"]
        if not re.fullmatch(r"[\w-][\w.-]*", name):
            raise ValueError("invalid_model_filename")
        path = directory / name
        if matches(path, expected):
            continue
        if not download:
            raise ValueError("model_digest_mismatch: " + name)
        partial = path.with_suffix(path.suffix + ".partial")
        fetch_file(f"{url}/resolve/{revision}/{name}", partial)
        if not matches(partial, expected):
            partial.unlink()
            raise ValueError("model_digest_mismatch: " + name)
        partial.replace(path)
    if {item.name for item in directory.iterdir()} != set(expected_files):
        raise ValueError("unexpected_model_files")
    print("detector checksums verified")


if __name__ == "__main__":
    materialize(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT, download=True)
