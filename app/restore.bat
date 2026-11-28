@echo off
chcp 65001 > nul
cd /d "%~dp0"
title 薬剤師国試 フラッシュカード（復元）
rem バックアップから復元する（確認あり）。ファイルを指定しなければ一覧から番号で選ぶ
set "PY="
py -3 -c "import sys" > nul 2>&1
if not errorlevel 1 set "PY=py -3"
if not defined PY set "PY=python"
%PY% server.py --restore %*
echo.
pause
