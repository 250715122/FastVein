"""打包版入口:启动后端(内含前端静态资源)并打开浏览器。

PyInstaller 打包:见仓库根目录 build_dist.bat;
端口可用环境变量 CODEMAP_PORT 覆盖(默认 8765)。
"""

from __future__ import annotations

import os
import threading
import webbrowser

import uvicorn

from codemap.server import app

PORT = int(os.environ.get("CODEMAP_PORT", "8765"))


def _open_browser() -> None:
    webbrowser.open(f"http://127.0.0.1:{PORT}/")


if __name__ == "__main__":
    threading.Timer(1.5, _open_browser).start()
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="info")
