@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 前端地址: http://127.0.0.1:5173/   (按 Ctrl+C 退出)
start "" http://127.0.0.1:5173/
python -m http.server 5173 --bind 127.0.0.1
