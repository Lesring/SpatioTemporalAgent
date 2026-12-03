@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 模拟后端（复用 B 的真实接口，LLM 用规则替代，无需 API Key）
echo 仅用于联调演示，数据不代表真实 Agent。地址: http://127.0.0.1:8000
python dev\mock_backend.py --port 8000 --flaky 0.2
pause
