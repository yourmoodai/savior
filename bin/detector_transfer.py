"""Resume one model download into a private partial file."""

import os
from pathlib import Path
import shutil
import stat
import sys
from urllib.request import Request, urlopen


def transfer(url: str, partial: Path) -> None:
    flags = os.O_RDWR | os.O_CREAT | (os.O_BINARY if os.name == "nt" else os.O_NOFOLLOW)
    if partial.is_symlink():
        raise ValueError("invalid_partial_file")
    with os.fdopen(os.open(partial, flags, 0o600), "r+b") as output:
        info = os.fstat(output.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            raise ValueError("invalid_partial_file")
        if hasattr(os, "fchmod"):
            os.fchmod(output.fileno(), 0o600)
        offset = info.st_size
        request = Request(f"{url}?download=true&offset={offset}",
                          headers={"Range": f"bytes={offset}-"} if offset else {})
        with urlopen(request, timeout=1200) as response:
            if response.status == 206:
                if not response.headers.get("content-range", "").startswith(f"bytes {offset}-"):
                    raise ValueError("invalid_download_range")
                output.seek(offset)
            else:
                output.truncate(0)
            shutil.copyfileobj(response, output)


if __name__ == "__main__":
    transfer(sys.argv[1], Path(sys.argv[2]))
