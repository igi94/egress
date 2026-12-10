#!/usr/bin/env python3
"""Compare the bundled WASM with the official verified release archive."""
import hashlib
import pathlib
import sys
import tarfile

EXPECTED_ARCHIVE_SHA256 = "e9a50713fa006a5d57601151a59697db828d24205d77616e84e39f7e981a6b98"


def main():
    archive = pathlib.Path(sys.argv[1])
    if hashlib.sha256(archive.read_bytes()).hexdigest() != EXPECTED_ARCHIVE_SHA256:
        raise RuntimeError("Official release archive hash mismatch")
    root = pathlib.Path("web/vendor/relate")
    with tarfile.open(archive, "r:gz") as tar:
        for name in ("relate_bg.wasm", "relate.js", "LICENSE", "THIRDPARTY-NOTICES.md"):
            local = (root / name).read_bytes()
            matches = [m for m in tar.getmembers() if m.isfile() and pathlib.PurePosixPath(m.name).name == name]
            matched = any(tar.extractfile(m).read() == local for m in matches)
            print(f"{name}: {'exact release match' if matched else 'no exact release match'}")
            if name == "relate_bg.wasm" and not matched:
                raise RuntimeError("Vendored WASM not identical to official v1.5.0; determine exact version before publication")
    notice_digest = hashlib.sha256((root / "THIRDPARTY-NOTICES.md").read_bytes()).hexdigest()
    if notice_digest != "e98fee08c8eaa2769d37debf670ed544c99bcea34cc8bbd1b9d44e2b02c685ea":
        print("Review: notice text differs from separately published release asset checksum")
    else:
        print("Third-party notices: exact official release asset checksum match")
    print("WASM binary provenance verified against official release archive.")


if __name__ == "__main__":
    main()
