#!/usr/bin/env python3
"""Summarize aapt dump xmltree output without parsing or executing APK code."""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from pathlib import Path

ELEMENT_RE = re.compile(r"^(?P<indent> *)E: (?P<tag>[A-Za-z0-9_-]+)(?:\s|$)")
ATTRIBUTE_RE = re.compile(r'^\s*A: android:(?P<name>[A-Za-z0-9_]+)\([^)]*\)=(?P<value>.*)$')
QUOTED_RE = re.compile(r'^"(?P<value>.*)"(?:\s|$)')


def value_text(raw: str) -> str:
    match = QUOTED_RE.match(raw.strip())
    if match:
        return match.group('value')
    return raw.strip()


def bool_value(raw: str):
    value = raw.strip().lower()
    if value in {'true', '0xffffffff', '(type 0x12)0xffffffff'}:
        return True
    if value in {'false', '0x0', '(type 0x12)0x0'}:
        return False
    if '0xffffffff' in value:
        return True
    if '0x0' in value:
        return False
    return None


def int_value(raw: str):
    match = re.search(r'\)(0x[0-9a-f]+)', raw, re.IGNORECASE) or re.search(r'0x([0-9a-f]+)', raw, re.IGNORECASE)
    if match:
        return int(match.group(1) if match.lastindex == 1 else match.group(2), 16)
    try:
        return int(raw.strip())
    except ValueError:
        return raw.strip()


def parse_blocks(lines):
    elements = []
    for index, line in enumerate(lines):
        match = ELEMENT_RE.match(line)
        if match:
            elements.append((index, len(match.group('indent')), match.group('tag')))
    for position, (start, indent, tag) in enumerate(elements):
        end = len(lines)
        for next_start, next_indent, _ in elements[position + 1:]:
            if next_indent <= indent:
                end = next_start
                break
        yield start, end, indent, tag


def block_attributes(lines, start, end, indent):
    attributes = {}
    attribute_indent = indent + 2
    for line in lines[start + 1:end]:
        if len(line) - len(line.lstrip(' ')) != attribute_indent:
            continue
        match = ATTRIBUTE_RE.match(line)
        if not match:
            continue
        key, raw = match.group('name'), match.group('value')
        if key in {'exported', 'enabled', 'allowBackup', 'largeHeap', 'extractNativeLibs', 'requestLegacyExternalStorage', 'debuggable', 'directBootAware', 'noHistory', 'grantUriPermissions', 'usesCleartextTraffic'}:
            attributes[key] = bool_value(raw)
        elif key in {'versionCode', 'compileSdkVersion', 'targetSdkVersion', 'minSdkVersion', 'foregroundServiceType', 'launchMode'}:
            attributes[key] = int_value(raw)
        elif key in {'versionName', 'compileSdkVersionCodename', 'authorities', 'permission', 'process', 'taskAffinity', 'targetActivity', 'name', 'label', 'theme', 'resource', 'value', 'scheme', 'host', 'mimeType', 'port', 'path'}:
            attributes[key] = value_text(raw)
    return attributes


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    lines = args.input.read_text(encoding='utf-8', errors='replace').splitlines()
    blocks = list(parse_blocks(lines))
    root = next((block_attributes(lines, s, e, i) for s, e, i, tag in blocks if tag == 'manifest'), {})
    package_match = next((re.search(r'^\s*A: package="([^"]+)"', line) for line in lines if 'A: package=' in line), None)
    if package_match:
        root['package'] = package_match.group(1)
    application = next((block_attributes(lines, s, e, i) for s, e, i, tag in blocks if tag == 'application'), {})
    sdk = next((block_attributes(lines, s, e, i) for s, e, i, tag in blocks if tag == 'uses-sdk'), {})

    permissions = []
    for start, end, indent, tag in blocks:
        if tag in {'uses-permission', 'uses-permission-sdk-23', 'uses-permission-sdk-m'}:
            attrs = block_attributes(lines, start, end, indent)
            if attrs.get('name'):
                permissions.append(attrs['name'])

    components = []
    for start, end, indent, tag in blocks:
        if tag not in {'activity', 'activity-alias', 'service', 'receiver', 'provider'}:
            continue
        attrs = block_attributes(lines, start, end, indent)
        component = {"type": tag, **attrs}
        filters = []
        metadata = []
        nested = blocks
        for nested_start, nested_end, nested_indent, nested_tag in nested:
            if not (start < nested_start < end) or nested_indent <= indent:
                continue
            if nested_tag == 'intent-filter':
                filter_item = {"actions": [], "categories": [], "data": []}
                for item_start, item_end, item_indent, item_tag in nested:
                    if not (nested_start < item_start < nested_end) or item_indent <= nested_indent:
                        continue
                    if item_tag in {'action', 'category', 'data'}:
                        item_attrs = block_attributes(lines, item_start, item_end, item_indent)
                        if item_tag == 'action' and item_attrs.get('name'):
                            filter_item['actions'].append(item_attrs['name'])
                        elif item_tag == 'category' and item_attrs.get('name'):
                            filter_item['categories'].append(item_attrs['name'])
                        elif item_tag == 'data':
                            filter_item['data'].append(item_attrs)
                filters.append(filter_item)
            elif nested_tag == 'meta-data':
                item_attrs = block_attributes(lines, nested_start, nested_end, nested_indent)
                if item_attrs:
                    metadata.append(item_attrs)
        if filters:
            component['intentFilters'] = filters
        if metadata:
            component['metaData'] = metadata
        components.append(component)

    foreground_types = {1: 'dataSync', 8: 'location', 32: 'mediaProjection', 64: 'camera', 128: 'microphone'}
    for component in components:
        value = component.get('foregroundServiceType')
        if isinstance(value, int):
            component['foregroundServiceTypes'] = [name for bit, name in foreground_types.items() if value & bit]

    result = {
        "package": root.get('package'),
        "versionCode": root.get('versionCode'),
        "versionName": root.get('versionName'),
        "compileSdkVersion": root.get('compileSdkVersion'),
        "sdk": sdk,
        "application": application,
        "permissionCount": len(permissions),
        "permissions": sorted(set(permissions)),
        "componentCounts": dict(Counter(item['type'] for item in components)),
        "componentCount": len(components),
        "exportedComponents": [item for item in components if item.get('exported') is True],
        "components": components,
        "source": str(args.input),
        "method": "aapt dump xmltree textual manifest projection; no APK execution",
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({key: value for key, value in result.items() if key != 'components' and key != 'permissions'}, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
