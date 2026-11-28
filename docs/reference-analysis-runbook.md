# Reference APK analysis runbook

## Gate before analysis

- Expected file: `reference/app.apk`
- Expected SHA-256: `d56fdb9f42beb123595f809d4c206efbfdd58f9436064f9bff4f5673195c8f77`
- Tool: REA `6.7.0`
- The file-transfer request is tracked separately; absence of the file is a hard stop. Do not substitute another APK or silently accept a hash mismatch.
- At the 2026-11-28 audit, `D:\hirmand\my mobile tracker\reference\app.apk` was absent. Three preserved copies at `D:\hirmand\app.apk`, `D:\hirmand\reference\app.apk` and `D:\hirmand\DeviceControl\reference\app.apk` were hash-identical; the retained raw REA run was generated from the `DeviceControl` copy. Do not copy/transfer a file as part of this read-only audit.

## Static-only workflow

From the project root, after the reference file is actually present, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\analyze-reference-apk.ps1
```

The script verifies the SHA-256 before running REA. It captures doctor/capability state, APK artifact inventory, Android package/resource probes, ZIP integrity and DEX-magic checks, safely extracts only selected ELF files to collision-free names, and records REA inspection for each ELF under `analysis-output/`. It never installs, launches or executes the APK. A failed or unavailable probe is recorded as unknown, not as proof that a feature or class is absent.

## Follow-up probes after inventory

- Inspect exact classes and methods using `inspect-android-class` / `inspect-android-method` only when class/method identities are returned by evidence.
- Trace class/method references using `trace-android-references` with exact class names.
- Build the Android application graph only from the exact REA evidence JSON returned by inventory commands; do not fabricate or hand-author evidence inputs.
- Inspect each native `.so` as a separate static artifact and preserve its digest/provenance.
- Extract network hosts, API paths and protocol evidence from actual strings/code/native references; do not infer endpoints from component names.

## Known tool limitations at the last environment check

- REA CLI 6.7.0 was present. In the retained run, `rea-capabilities`, artifact inventory, ZIP analysis and all seven selected ELF inspections succeeded; `rea-doctor` exited 1 because optional analysis engines and a VS Code registration were unavailable/misaligned.
- JADX and Ghidra were not configured; Hopper was unsupported on this Windows host; IDA and Kuna were not configured. Java 25.0.3 was present.
- `inspect-apktool-client` reported that the apktool launcher was not found. `inspect-android-package` reported that the caller-supplied JADX MCP JAR was not configured; `decode-android-resources` reported unavailable apktool. These failed probes are unknown, not negative feature findings. The decoded manifest/resources were separately obtained with Android SDK `aapt`; raw AAPT console output is not in the retained REA run directory.
- The hash-matched APK has no `.dex`/`.jar` entries and no recognized DEX magic. REA `extract-artifact` refused bulk extraction because `res/2f.xml` and `res/2F.xml` cannot both be stored by the destination filesystem. The custom ZIP script read the archive without bulk extraction and wrote only seven selected ELF entries under generated unique names.
- Ghidra is not configured and Hopper is unsupported on Windows, so native function decompilation is not available. REA artifact inspection did complete for each extracted ELF file.
- APK signature verification fails with a v2 chunked SHA-256 digest mismatch. Keep the APK static-only; do not install or execute it.

\n
