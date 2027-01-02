#!/usr/bin/env python3
"""LiveParse 插件集合构建脚本（零第三方依赖，Python 3.9+）。

扫描仓库根目录下 `<pluginId>/<version>/manifest.json`，对每个插件挑选版本号最高的
版本，输出：

  dist/<pluginId>-<version>.zip           扁平根目录插件包（manifest.json / index.js 在顶层）
  dist/<pluginId>-<version>.zip.sha256    SHA-256 校验文件
  dist/assets/<pluginId>_icon.png         订阅源图标
  dist/source.json                        插件集合订阅源（多插件 plugins[]）

用法：
  python3 scripts/build_collection.py
  python3 scripts/build_collection.py --base-url https://cdn.jsdelivr.net/gh/OWNER/REPO@main/dist
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import pathlib
import re
import shutil
import sys
import urllib.parse
import zipfile
from typing import Any

ZIP_FIXED_TIMESTAMP = (2020, 1, 1, 0, 0, 0)
PLUGIN_ID_RE = re.compile(r"^[a-z0-9_-]+$")
SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$")
DEFAULT_BASE_URL = "https://cdn.jsdelivr.net/gh/whylkk/liveparse-huangguaduanju@main/dist"
DEFAULT_RAW_URL = "https://raw.githubusercontent.com/whylkk/liveparse-huangguaduanju/main/dist"
DEFAULT_GH_URL = "https://github.com/whylkk/liveparse-huangguaduanju/raw/main/dist"
DEFAULT_SOURCE_NAME = "LiveParse 插件集合（黄瓜短剧 + 西瓜采集资源）"


def semver_key(version: str) -> tuple[int, int, int] | None:
    m = SEMVER_RE.match(version)
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else None


def make_zip_info(arc_name: str) -> zipfile.ZipInfo:
    info = zipfile.ZipInfo(filename=arc_name, date_time=ZIP_FIXED_TIMESTAMP)
    info.external_attr = 0o100644 << 16
    info.compress_type = zipfile.ZIP_DEFLATED
    return info


def validate(plugin_dir: pathlib.Path) -> dict[str, Any]:
    manifest_path = plugin_dir / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"缺少 manifest.json: {plugin_dir}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError(f"manifest.json 必须是对象: {plugin_dir}")

    plugin_id = str(manifest.get("pluginId", "")).strip()
    version = str(manifest.get("version", "")).strip()
    if not PLUGIN_ID_RE.match(plugin_id):
        raise ValueError(f"非法 pluginId: {plugin_id!r} ({plugin_dir})")
    if semver_key(version) is None:
        raise ValueError(f"非法 version: {version!r} ({plugin_dir})")
    if plugin_dir.name != version:
        raise ValueError(f"目录名 {plugin_dir.name!r} 与 manifest.version {version!r} 不一致")
    if plugin_dir.parent.name != plugin_id:
        raise ValueError(f"父目录 {plugin_dir.parent.name!r} 与 manifest.pluginId {plugin_id!r} 不一致")
    if manifest.get("apiVersion") != 1:
        raise ValueError(f"apiVersion 必须为 1: {plugin_dir}")
    if str(manifest.get("entry", "")).strip() != "index.js":
        raise ValueError(f"entry 必须为 index.js: {plugin_dir}")
    if not str(manifest.get("displayName", "")).strip():
        raise ValueError(f"缺少 displayName: {plugin_dir}")
    if not str(manifest.get("platformDescription", "")).strip():
        raise ValueError(f"缺少 platformDescription: {plugin_dir}")
    if not isinstance(manifest.get("capabilities"), dict):
        raise ValueError(f"缺少 capabilities: {plugin_dir}")
    if not (plugin_dir / "index.js").is_file():
        raise FileNotFoundError(f"缺少 index.js: {plugin_dir}")
    if not (plugin_dir / "assets").is_dir():
        raise FileNotFoundError(f"缺少 assets/: {plugin_dir}")

    for preload in manifest.get("preloadScripts", []) or []:
        if not isinstance(preload, str) or not preload.strip() or ".." in preload:
            raise ValueError(f"非法 preloadScripts: {preload!r} ({plugin_dir})")
        if not (plugin_dir / preload).is_file():
            raise FileNotFoundError(f"缺少 preload 脚本: {plugin_dir / preload}")
    return manifest


def discover(root: pathlib.Path) -> dict[str, pathlib.Path]:
    """返回 pluginId -> 最高可构建版本目录（跳过不完整目录）。"""
    latest: dict[str, tuple[tuple[int, int, int], pathlib.Path]] = {}
    skipped: list[str] = []
    for child in sorted(root.iterdir()):
        if not child.is_dir() or child.name.startswith(".") or child.name in {"scripts", "dist"}:
            continue
        for version_dir in sorted(child.iterdir()):
            if not version_dir.is_dir():
                continue
            key = semver_key(version_dir.name)
            if key is None or not (version_dir / "manifest.json").is_file():
                continue
            # 跳过不完整的版本目录（只上传了 manifest 或缺少 assets 的半成品）
            if not (version_dir / "index.js").is_file() or not (version_dir / "assets").is_dir():
                skipped.append(version_dir.relative_to(root).as_posix())
                continue
            plugin_id = child.name
            if plugin_id not in latest or key > latest[plugin_id][0]:
                latest[plugin_id] = (key, version_dir)
    for item in skipped:
        print(f"[SKIP] 不完整版本目录已忽略: {item}")
    return {pid: path for pid, (_, path) in latest.items()}


def pack(plugin_dir: pathlib.Path, out_dir: pathlib.Path) -> tuple[str, str, str]:
    """打包扁平 zip，返回 (zip 文件名, sha256, 图标相对路径或空串)。"""
    manifest = validate(plugin_dir)
    plugin_id = str(manifest["pluginId"]).strip()
    zip_name = f"{plugin_id}-{manifest['version']}.zip"
    zip_path = out_dir / zip_name

    canonical = dict(manifest)
    canonical["entry"] = "index.js"

    rel_assets: list[str] = []
    assets_dir = plugin_dir / "assets"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            make_zip_info("manifest.json"),
            (json.dumps(canonical, ensure_ascii=False, indent=2) + "\n").encode("utf-8"),
        )
        zf.writestr(make_zip_info("index.js"), (plugin_dir / "index.js").read_bytes())
        for preload in canonical.get("preloadScripts", []) or []:
            zf.writestr(make_zip_info(preload), (plugin_dir / preload).read_bytes())
        for asset in sorted(assets_dir.rglob("*")):
            if not asset.is_file() or asset.name.startswith("."):
                continue
            arc = f"assets/{asset.relative_to(assets_dir).as_posix()}"
            rel_assets.append(arc)
            zf.writestr(make_zip_info(arc), asset.read_bytes())

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    (out_dir / f"{zip_name}.sha256").write_text(f"{digest}  {zip_name}\n", encoding="utf-8")

    # 订阅源图标：优先 live_card_<pluginId>.png
    primary = f"assets/live_card_{plugin_id}.png"
    icon_rel = ""
    icon_src = plugin_dir / primary
    if not icon_src.is_file():
        pngs = [p for p in rel_assets if p.lower().endswith(".png")]
        pref = [p for p in pngs if "live_card" in p] or pngs
        if pref:
            icon_src = plugin_dir / pref[0]
            primary = pref[0]
    if icon_src.is_file():
        icon_rel = f"assets/{plugin_id}_icon.png"
        (out_dir / icon_rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(icon_src, out_dir / icon_rel)
    return zip_name, digest, icon_rel


def main() -> int:
    parser = argparse.ArgumentParser(description="构建 LiveParse 插件集合（多插件 zip + source.json）")
    parser.add_argument("--root", default=pathlib.Path("."), type=pathlib.Path, help="仓库根目录（默认当前目录）")
    parser.add_argument("--out", default=pathlib.Path("./dist"), type=pathlib.Path, help="产物目录（默认 ./dist）")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help="zip/图标/source.json 的公网基础地址")
    parser.add_argument("--raw-url", default=DEFAULT_RAW_URL, help="备用回退地址（raw.githubusercontent 的 dist 目录）")
    parser.add_argument("--gh-url", default=DEFAULT_GH_URL, help="第二条回退地址（github.com/raw 的 dist 目录）")
    parser.add_argument("--source-name", default=DEFAULT_SOURCE_NAME, help="订阅源展示名")
    parser.add_argument("--keep-old", action="store_true", help="保留 dist 中旧版本的 zip/sha256")
    args = parser.parse_args()

    root = args.root.resolve()
    out_dir = args.out.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    base_url = args.base_url.rstrip("/")
    raw_url = args.raw_url.rstrip("/")
    gh_url = args.gh_url.rstrip("/")

    plugins = discover(root)
    if not plugins:
        raise SystemExit("未发现任何插件目录（应形如 <pluginId>/<version>/manifest.json）")

    if not args.keep_old:
        for stale in list(out_dir.glob("*.zip")) + list(out_dir.glob("*.zip.sha256")):
            stale.unlink()

    entries: list[dict[str, Any]] = []
    for plugin_id in sorted(plugins):
        plugin_dir = plugins[plugin_id]
        manifest = validate(plugin_dir)
        version = str(manifest["version"]).strip()
        zip_name, digest, icon_rel = pack(plugin_dir, out_dir)
        zip_url = f"{base_url}/{zip_name}"
        entry: dict[str, Any] = {
            "pluginId": plugin_id,
            "version": version,
            "platform": str(manifest.get("platform") or plugin_id),
            "platformName": str(manifest.get("platformName") or manifest.get("displayName") or plugin_id),
            "platformDescription": str(manifest["platformDescription"]),
            "liveTypes": manifest.get("liveTypes") or [],
            "zipURL": zip_url,
            "zipURLs": [zip_url, f"{raw_url}/{zip_name}", f"{gh_url}/{zip_name}"],
            "sha256": digest,
            "auth": manifest.get("auth") or {"required": False, "credentialKinds": []},
            "capabilities": manifest["capabilities"],
            "changelog": manifest.get("changelog") if isinstance(manifest.get("changelog"), list) else [],
            "visibility": "public",
        }
        if manifest.get("hostBehavior"):
            entry["hostBehavior"] = manifest["hostBehavior"]
        if icon_rel:
            icon_url = f"{base_url}/{icon_rel}"
            entry.update(
                {
                    "icon": icon_rel,
                    "iosIcon": icon_rel,
                    "tvosIcon": icon_rel,
                    "macosIcon": icon_rel,
                    "iconURL": icon_url,
                }
            )
        entries.append(entry)
        print(f"[OK] {plugin_id} {version}  sha256={digest}")

    source_payload = {
        "apiVersion": 1,
        "generatedAt": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sourceName": args.source_name,
        "plugins": entries,
    }
    source_path = out_dir / "source.json"
    source_path.write_text(json.dumps(source_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    source_url = f"{base_url}/source.json"
    deep_link = "angellive://install-source?source=" + urllib.parse.quote(source_url, safe="")
    print(f"\n插件数: {len(entries)}")
    print(f"订阅源: {source_path}")
    print(f"订阅地址: {source_url}")
    print(f"深链: {deep_link}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"[ERROR] {exc}", file=sys.stderr)
        sys.exit(1)
