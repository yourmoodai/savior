"""Materialize the pinned delivery detector and verify every byte used by CI."""

import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

CATALOG = Path(__file__).resolve().parents[1] / "models/catalog.json"
DEFAULT = Path(".cache/models/mudes-en-base")


def detector(catalog: Path) -> dict:
    data = json.loads(catalog.read_text())
    models = data["models"]
    if data["schema_version"] != 1 or len({m["id"] for m in models}) != len(models):
        raise ValueError("invalid_model_catalog")
    ids = {m["id"] for m in models}
    if not {"mudes/en-base", "Qwen/Qwen3-4B-Instruct-2507", "google/gemma-4-12B-it"} <= ids:
        raise ValueError("invalid_model_catalog")
    for model in models:
        roles = model["roles"]
        provenance = model["provenance"]
        prohibited = set(model["scope"]["prohibited"])
        if (not all(model.get(key) for key in ("display_name", "publisher", "task", "artifacts"))
                or model["license"] != "Apache-2.0" or model["distribution"] != "explicit_local_download"
                or not roles or set(roles) - {"delivery_detector", "local_judge", "cross_model_judge"}
                or not model["scope"]["allowed"] or not {"provider_policy_enforcement", "certification"} <= prohibited
                or "local_judge" in roles and "delivery_detector" not in prohibited
                or not all(provenance.get(key) for key in ("upstream_url", "upstream_revision", "license_url"))):
            raise ValueError("invalid_model_catalog")
        for artifact in model["artifacts"]:
            if not isinstance(artifact["file"], str) or not re.fullmatch("[a-f0-9]{64}", artifact["sha256"]):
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
        if partial.is_symlink():
            raise ValueError("invalid_partial_file")
        offset = partial.stat().st_size if partial.exists() else 0
        request = Request(f"{url}/resolve/{revision}/{name}?download=true&offset={offset}",
                          headers={"Range": f"bytes={offset}-"} if offset else {})
        with urlopen(request, timeout=1200) as response:
            resumed = response.status == 206
            if resumed and not response.headers.get("content-range", "").startswith(f"bytes {offset}-"):
                raise ValueError("invalid_download_range")
            with partial.open("ab" if resumed else "wb") as output:
                shutil.copyfileobj(response, output)
        if not matches(partial, expected):
            partial.unlink()
            raise ValueError("model_digest_mismatch: " + name)
        partial.replace(path)
    print("detector checksums verified")


if __name__ == "__main__":
    materialize(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT, download=True)
