"""把 extension/ 打成可直接加载到浏览器的 zip（路径统一用 / 分隔）。

用法：python tools/package.py
产物：dist/vertical-text-<version>.zip
"""
import json
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "extension")
DIST = os.path.join(ROOT, "dist")
os.makedirs(DIST, exist_ok=True)

with open(os.path.join(SRC, "manifest.json"), encoding="utf-8") as f:
    version = json.load(f)["version"]

dst = os.path.join(DIST, "vertical-text-" + version + ".zip")
with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as z:
    for base, dirs, files in os.walk(SRC):
        dirs.sort()
        for name in sorted(files):
            full = os.path.join(base, name)
            rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
            z.write(full, rel)

print("packaged:", os.path.relpath(dst, ROOT))
print("entries :", len(zipfile.ZipFile(dst).namelist()))
print("size    :", os.path.getsize(dst), "bytes")
