"""Compile offline notices from distributed dependencies and upstream license texts."""

import html
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache/source/licenses"
LOCAL = {
    "Tauri (MIT)": "@tauri-apps/api/LICENSE-MIT",
    "Tauri (Apache 2.0)": "@tauri-apps/api/LICENSE-APACHE-2.0",
    "Three.js": "three/LICENSE",
    "React": "react/LICENSE",
    "React DOM": "react-dom/LICENSE",
    "fflate": "fflate/LICENSE",
    "Lucide / Feather": "lucide-react/LICENSE",
}
UPSTREAM = {
    "Pyodide, MPL-2.0": "https://raw.githubusercontent.com/pyodide/pyodide/0.28.3/LICENSE",
    "CPython 3.13.2": "https://raw.githubusercontent.com/python/cpython/v3.13.2/LICENSE",
    "Open Data Commons ODbL 1.0": "https://raw.githubusercontent.com/spdx/license-list-data/main/text/ODbL-1.0.txt",
    "Creative Commons CC0 1.0": "https://raw.githubusercontent.com/spdx/license-list-data/main/text/CC0-1.0.txt",
    "PM01-EDU 三维模型，BSD-3-Clause": "https://raw.githubusercontent.com/engineai-robotics/engineai_robotics_native_sdk/6065bb219e3c15cbf93ab240fcfd737d6f007816/LICENSE.txt",
}


def build():
    texts = {
        name: (ROOT / "node_modules" / filename).read_text(encoding="utf8")
        for name, filename in LOCAL.items()
    }
    CACHE.mkdir(parents=True, exist_ok=True)
    for i, (name, url) in enumerate(UPSTREAM.items()):
        path = CACHE / (str(i) + ".txt")
        if not path.is_file():
            subprocess.run(
                ["curl.exe", "-fsSL", "--retry", "2", "-o", str(path), url], check=True
            )
        texts[name] = path.read_text(encoding="utf8")
    page = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>第三方软件与数据许可</title><style>body{font:13px/1.6 system-ui;margin:1em}pre{white-space:pre-wrap;overflow-wrap:anywhere}h2{font-size:1.1em}</style><h1>第三方许可</h1>'
    for name, terms in texts.items():
        page += (
            "<h2>" + html.escape(name) + "</h2><pre>" + html.escape(terms) + "</pre>"
        )
    (ROOT / "public/licenses.html").write_text(page + "</html>", encoding="utf8")


if __name__ == "__main__":
    build()
