#!/usr/bin/env python3
"""Read-only ZIP/APK inventory, string triage and selected ELF extraction."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import struct
import sys
import zipfile
from collections import Counter
from pathlib import Path

EXPECTED_SHA256 = "d56fdb9f42beb123595f809d4c206efbfdd58f9436064f9bff4f5673195c8f77"
URL_RE = re.compile(r"https?://[^\s\"'<>]{5,300}", re.IGNORECASE)
DOMAIN_RE = re.compile(r"(?<![A-Za-z0-9.-])(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:com|net|org|io|app|ir|ru|cn|info|biz|co|me|dev|xyz|top)(?![A-Za-z0-9.-])", re.IGNORECASE)
IP_RE = re.compile(r"(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)")
KEYWORD_RE = re.compile(r"api|https?|wss?|socket|mqtt|firebase|token|upload|record|screen|call|sms|location|camera|notification|accessibility|sqlite|dex", re.IGNORECASE)
DEX_MAGIC_RE = re.compile(rb"dex\n0(?:35|36|37|38|39|40|41)\x00")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def elf_facts(data: bytes) -> dict:
    if not data.startswith(b"\x7fELF") or len(data) < 20:
        return {}
    elf_class = {1: "ELF32", 2: "ELF64"}.get(data[4], "unknown")
    endian = "<" if data[5] == 1 else ">" if data[5] == 2 else None
    machine = struct.unpack(endian + "H", data[18:20])[0] if endian else None
    machine_name = {3: "x86", 40: "ARM", 62: "x86_64", 183: "AArch64"}.get(machine, "unknown")
    return {"elfClass": elf_class, "machine": machine, "machineName": machine_name}


def main() -> int:
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser()
    parser.add_argument("--apk", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()

    apk = args.apk.resolve()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    apk_hash = hashlib.sha256(apk.read_bytes()).hexdigest()
    if apk_hash != EXPECTED_SHA256:
        raise SystemExit(f"SHA-256 mismatch; expected {EXPECTED_SHA256}, got {apk_hash}")

    entries = []
    dex_magic_hits = []
    elf_entries = []
    nested_archives = []
    candidate_strings = set()
    casefold_paths = Counter()
    extensions = Counter()
    encrypted_count = 0
    total_uncompressed = 0
    bad_crc = None

    with zipfile.ZipFile(apk, "r") as archive:
        bad_crc = archive.testzip()
        for index, info in enumerate(archive.infolist()):
            path = info.filename
            casefold_paths[path.casefold()] += 1
            extension = Path(path).suffix.lower() or "<none>"
            extensions[extension] += 1
            total_uncompressed += info.file_size
            encrypted = bool(info.flag_bits & 0x1)
            encrypted_count += int(encrypted)
            data = archive.read(info) if not info.is_dir() else b""
            item = {
                "path": path,
                "size": info.file_size,
                "compressedSize": info.compress_size,
                "compression": info.compress_type,
                "crc32": f"{info.CRC:08x}",
                "encrypted": encrypted,
                "sha256": sha256(data) if data else None,
                "magic": data[:8].hex() if data else None,
            }
            for match in DEX_MAGIC_RE.finditer(data):
                dex_magic_hits.append({"path": path, "offset": match.start(), "magic": match.group().decode('ascii', errors='replace')})
            if data.startswith(b"\x7fELF"):
                facts = elf_facts(data)
                item.update(facts)
                elf_entries.append({"path": path, "size": len(data), "sha256": item["sha256"], **facts})
                safe_name = f"{len(elf_entries):02d}-{Path(path).name}"
                target = output / "native" / safe_name
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
                item["extractedAs"] = str(target)
            if data.startswith(b"PK\x03\x04"):
                nested_archives.append(path)

            app_resource = path == 'resources.arsc' or path.startswith('res/') or (
                path.startswith('assets/') and path != 'assets/PublicSuffixDatabase.list'
            )
            if app_resource and not data.startswith(b"\x7fELF"):
                text = data.decode("latin-1", errors="ignore")
                for match in URL_RE.findall(text):
                    if all(32 <= ord(char) < 127 for char in match):
                        candidate_strings.add((path, "url", match[:300]))
                for match in DOMAIN_RE.findall(text):
                    if all(char.isascii() and (char.isalnum() or char in '.-') for char in match):
                        candidate_strings.add((path, "domain", match.lower()))
                for match in IP_RE.findall(text):
                    octets = [int(part) for part in match.split(".")]
                    if all(0 <= part <= 255 for part in octets):
                        candidate_strings.add((path, "ip", match))
                if KEYWORD_RE.search(text):
                    for run in re.findall(r"[\x20-\x7e]{5,}", text):
                        if KEYWORD_RE.search(run):
                            candidate_strings.add((path, "keyword", run[:300]))
            entries.append(item)

    case_collisions = [paths for paths, count in casefold_paths.items() if count > 1]
    dex_files = [item["path"] for item in entries if item["path"].lower().endswith(".dex")]
    summary = {
        "apkPath": str(apk),
        "sha256": apk_hash,
        "zipTestzipFailure": bad_crc,
        "entryCount": len(entries),
        "totalUncompressedBytes": total_uncompressed,
        "encryptedEntryCount": encrypted_count,
        "extensions": extensions.most_common(),
        "dexNamedEntries": dex_files,
        "dexMagicHits": dex_magic_hits,
        "elfEntries": elf_entries,
        "nestedArchives": nested_archives,
        "caseInsensitivePathCollisions": case_collisions,
        "networkAndBehaviorStringCandidates": [
            {"path": path, "kind": kind, "value": value}
            for path, kind, value in sorted(
                candidate_strings,
                key=lambda item: (0 if item[0] == 'resources.arsc' else 1 if item[0].startswith('res/values') else 2, item[0], item[1], item[2]),
            )[:500]
        ],
        "entries": entries,
        "executionPolicy": "read-only ZIP parsing; APK was not installed or executed",
    }
    (output / "zip-analysis.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "sha256": apk_hash,
        "entryCount": len(entries),
        "encryptedEntryCount": encrypted_count,
        "zipTestzipFailure": bad_crc,
        "dexNamedEntries": dex_files,
        "dexMagicHits": dex_magic_hits,
        "elfEntries": elf_entries,
        "nestedArchives": nested_archives,
        "caseInsensitivePathCollisions": case_collisions,
        "networkAndBehaviorStringCandidateCount": len(candidate_strings),
    }, ensure_ascii=True, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
