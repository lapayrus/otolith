#!/usr/bin/env python3
"""Package the otolith binary and license files for one release target."""

import argparse
import pathlib
import tarfile
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent


def archive_members(target: str, binary: pathlib.Path) -> list[tuple[str, pathlib.Path, int]]:
    binary_name = "otolith.exe" if "windows" in target else "otolith"
    return [
        (binary_name, binary, 0o755),
        ("LICENSE", ROOT / "LICENSE", 0o644),
        ("README.md", ROOT / "README.md", 0o644),
    ]


def write_tar_gz(path: pathlib.Path, members: list[tuple[str, pathlib.Path, int]]) -> None:
    with tarfile.open(path, "w:gz") as archive:
        for name, source, mode in members:
            info = archive.gettarinfo(str(source), arcname=name)
            info.mode = mode
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            info.mtime = 0
            with source.open("rb") as handle:
                archive.addfile(info, handle)


def write_zip(path: pathlib.Path, members: list[tuple[str, pathlib.Path, int]]) -> None:
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, source, mode in members:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (mode & 0xFFFF) << 16
            archive.writestr(info, source.read_bytes())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", required=True, help="rustc target triple")
    parser.add_argument("--version", required=True, help="release version without leading v")
    parser.add_argument("--binary", required=True, type=pathlib.Path)
    parser.add_argument("--out-dir", required=True, type=pathlib.Path)
    args = parser.parse_args()

    binary = args.binary.resolve()
    if not binary.is_file():
        raise SystemExit(f"binary not found: {binary}")
    members = archive_members(args.target, binary)
    for _, source, _ in members:
        if not source.is_file():
            raise SystemExit(f"release file not found: {source}")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    if "windows" in args.target:
        archive = args.out_dir / f"otolith-{args.version}-{args.target}.zip"
        write_zip(archive, members)
        with zipfile.ZipFile(archive) as written:
            expected = [name for name, _, _ in members]
            if sorted(written.namelist()) != sorted(expected):
                raise SystemExit(f"archive contents mismatch in {archive}")
    else:
        archive = args.out_dir / f"otolith-{args.version}-{args.target}.tar.gz"
        write_tar_gz(archive, members)
        with tarfile.open(archive, "r:gz") as written:
            expected = [name for name, _, _ in members]
            if sorted(written.getnames()) != sorted(expected):
                raise SystemExit(f"archive contents mismatch in {archive}")
    print(archive)


if __name__ == "__main__":
    main()
