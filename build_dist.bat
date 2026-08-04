@echo off
rem FastVein 打包分发:前端构建 + PyInstaller 单 exe(输出 dist\FastVein.exe)
rem 依赖:Node.js(构建前端)、pip install pyinstaller
setlocal
chcp 65001 >nul
cd /d "%~dp0"

echo [1/3] 构建前端…
cd web
call npm run build || (echo 前端构建失败 & exit /b 1)
cd ..

echo [2/3] 检查 Java / TS 分析器产物…
if not exist "analyzer\java-analyzer\target\java-analyzer.jar" (
    echo [提示] java-analyzer.jar 不存在,打包产物将不支持 Java 分析。
    echo        如需支持:cd analyzer\java-analyzer ^&^& mvn -DskipTests package
)
if not exist "analyzer\ts-analyzer\node_modules\typescript" (
    echo [提示] ts-analyzer 依赖未安装,打包产物将不支持 TS/JS 分析。
    echo        如需支持:cd analyzer\ts-analyzer ^&^& npm install
)

echo [3/3] PyInstaller 打包…
cd analyzer
rem --specpath 会改变相对路径基准,这里全部用绝对路径
set ROOT=%~dp0
set ADD_DATA=--add-data "%ROOT%web\dist;web-dist"
if exist "java-analyzer\target\java-analyzer.jar" set ADD_DATA=%ADD_DATA% --add-data "%ROOT%analyzer\java-analyzer\target\java-analyzer.jar;java-analyzer\target"
if exist "ts-analyzer\node_modules\typescript" set ADD_DATA=%ADD_DATA% --add-data "%ROOT%analyzer\ts-analyzer\index.mjs;ts-analyzer" --add-data "%ROOT%analyzer\ts-analyzer\node_modules;ts-analyzer\node_modules"

rem excludes:排除全局环境里与本工具无关的大包,显著缩小体积
set EXCLUDES=--exclude-module pandas --exclude-module numpy --exclude-module matplotlib ^
    --exclude-module PIL --exclude-module pyarrow --exclude-module lxml ^
    --exclude-module sqlalchemy --exclude-module psycopg2 --exclude-module pytest ^
    --exclude-module Crypto --exclude-module nacl --exclude-module oss2 ^
    --exclude-module aliyunsdkcore --exclude-module openpyxl --exclude-module tkinter ^
    --exclude-module zope --exclude-module scipy --exclude-module IPython ^
    --exclude-module playwright --exclude-module cryptography --exclude-module bcrypt

python -m PyInstaller --noconfirm --onefile --name FastVein ^
    --distpath ..\dist --workpath ..\build-dist --specpath ..\build-dist ^
    --collect-all jedi --collect-all parso ^
    %EXCLUDES% %ADD_DATA% desktop.py || (echo 打包失败 & exit /b 1)

cd ..
echo.
echo 完成:dist\FastVein.exe
echo 使用:双击运行,浏览器自动打开 http://127.0.0.1:8765/
echo       分析数据保存在 exe 同目录的 data\ 下;AI 需在 exe 旁放 .env(OPENAI_API_KEY=...)
echo       Java 分析需本机 JDK 21;TS/JS 分析需本机 Node.js
endlocal
