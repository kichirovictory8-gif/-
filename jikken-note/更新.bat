@echo off
cd /d "%~dp0"
title 実験ノート印刷ツールの更新（GitHub から取り込み）
echo ==================================================
echo  実験ノート印刷ツール：GitHub から最新版を取り込みます
echo  （data フォルダの記録・合言葉は変わりません）
echo ==================================================
echo.
where git >nul 2>nul
if errorlevel 1 goto nogit
git rev-parse --is-inside-work-tree >nul 2>nul
if errorlevel 1 goto norepo

echo ツールを起動している黒い画面は閉じましたか？
echo （開いたままだと、古い版が動き続けます。閉じてから続けてください）
pause
echo.

rem ---- 念のため、更新の前にデータをバックアップ ----
if not exist "data\notebook.db" goto pull
if not exist backup mkdir backup
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmmss"') do set TS=%%i
copy /y "data\notebook.db" "backup\before_update_%TS%.db" >nul
if errorlevel 1 goto bkfail
echo データをバックアップしました：backup\before_update_%TS%.db
echo.

:pull
rem ---- 自分で書き換えたファイルがあるか確認 ----
set DIRTY=
for /f "delims=" %%s in ('git status --porcelain') do set DIRTY=1
if defined DIRTY (
  echo 【注意】このフォルダの中に、書き換えたファイル（または新しいファイル）があります：
  git status --short
  echo.
  echo 自分で開発中の変更なら、先に保存（コミット）してください。README の「自分で直すとき」を参照。
  echo このまま続けると、ぶつからない変更だけを取り込みます。
  pause
)
echo GitHub から取り込み中...
git pull --ff-only
if errorlevel 1 goto pullfail
echo.
echo 更新しました。起動.bat / 起動（共有）.bat（またはデスクトップのアイコン）で起動してください。
echo 他のPCでは「ツールが新しくなりました」と出たら「再読み込み」を押すだけです。
goto end

:nogit
echo Git が見つかりませんでした。
echo https://git-scm.com/ から「Git for Windows」をインストールしてから、もう一度実行してください。
goto end
:norepo
echo このフォルダは Git で取り出したもの（git clone）ではありません。
echo README.md の「初回セットアップ（ZIP 版からの移行）」の手順で取り出し直してください。
goto end
:bkfail
echo データのバックアップに失敗したので、更新を中止しました（data\notebook.db を確認してください）。
goto end
:pullfail
echo.
echo 更新できませんでした。考えられる原因：
echo  ・インターネットにつながっていない／GitHub にサインインできない
echo  ・このPCで書き換えたファイルが、GitHub の変更とぶつかっている
echo    → README.md の「困ったとき」を見てください（記録のデータは無事です）。
:end
echo.
pause
