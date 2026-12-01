@echo off
cd /d "%~dp0"
title 実験ノート印刷ツール（共有モード）
rem 起動の前に、GitHub に新しい版があれば自動で取り込む（つながらないときは今の版で起動）
rem 更新したときは、新しくなったこの bat を最初から読み直して起動する（同じ行に書くのは、書き換わっても途中から読まないため）
call "%~dp0auto_update.bat" start & if errorlevel 9 (set JN_UPDATED=1& call "%~f0" & exit /b)
where python >nul 2>nul
if %errorlevel%==0 (
  python app.py --share
  goto end
)
where py >nul 2>nul
if %errorlevel%==0 (
  py app.py --share
  goto end
)
echo Python が見つかりませんでした。
echo https://www.python.org/ から Python をインストールしてください。
echo インストール時に「Add python.exe to PATH」にチェックを入れてください。
:end
echo.
echo サーバが停止しました。何かキーを押すとこの画面を閉じます。
pause >nul
