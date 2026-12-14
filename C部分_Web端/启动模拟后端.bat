@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 规则模拟后端（复用后端真实接口，大模型用规则模拟替代，无需 API Key）
echo 仅用于功能演示，结果不代表真实模型能力。地址: http://127.0.0.1:8000
python dev\mock_backend.py --port 8000 --flaky 0.2
pause
