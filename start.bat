@echo off
rem FastVein 一键启动:后端(FastAPI, 127.0.0.1:8765) + 前端(Vite, localhost:5173)
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo [FastVein] 检查端口占用...
set PORT_BUSY=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r ":8765 .*LISTENING"') do set PORT_BUSY=%%p
if defined PORT_BUSY (
    echo [警告] 端口 8765 已被进程 %PORT_BUSY% 占用。若为旧后端,请先执行:
    echo         taskkill /F /PID %PORT_BUSY%
    echo         然后重新运行本脚本。
    pause
    exit /b 1
)
set PORT_BUSY=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r ":5173 .*LISTENING"') do set PORT_BUSY=%%p
if defined PORT_BUSY (
    echo [警告] 端口 5173 已被进程 %PORT_BUSY% 占用(可能前端已在运行),跳过前端启动。
    set SKIP_WEB=1
)

if not exist "analyzer\.env" (
    echo [提示] analyzer\.env 不存在,AI 功能不可用。可创建该文件并写入 OPENAI_API_KEY=你的key
)

echo [FastVein] 启动后端 http://127.0.0.1:8765 ...
start "codemap-backend" cmd /k "cd /d %~dp0analyzer && python -m uvicorn codemap.server:app --host 127.0.0.1 --port 8765"

if not defined SKIP_WEB (
    echo [FastVein] 启动前端 http://localhost:5173 ...
    start "codemap-web" cmd /k "cd /d %~dp0web && npm run dev"
)

timeout /t 3 /nobreak >nul
start "" http://localhost:5173
echo [FastVein] 已启动。关闭弹出的两个命令行窗口即可停止服务。
endlocal
