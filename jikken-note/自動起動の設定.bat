@echo off
cd /d "%~dp0"
title 実験ノート印刷ツール：自動起動の設定
echo ============================================================
echo  Windows を起動（サインイン）したときに、実験ノート印刷ツールを
echo  自動で立ち上げるかどうかを設定します（ホストPC用）。
echo ============================================================
echo.
echo   1 : 自動起動を オン にする（共有モードで自動起動）
echo   2 : 自動起動を オフ にする
echo.
set CHOICE=1
set /p CHOICE=番号を入力して Enter を押してください [1]: 
set "LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\実験ノート印刷（自動起動）.lnk"

if "%CHOICE%"=="2" goto off

rem ---- オン：スタートアップにショートカットを作る（最小化で起動） ----
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:APPDATA+'\Microsoft\Windows\Start Menu\Programs\Startup\実験ノート印刷（自動起動）.lnk'); $s.TargetPath='%~dp0起動（共有）.bat'; $s.WorkingDirectory='%~dp0'; $s.WindowStyle=7; $s.IconLocation='%~dp0static\icon.ico,0'; $s.Description='実験ノート印刷ツール（自動起動・共有モード）'; $s.Save()"
if errorlevel 1 goto failon
echo.
echo 自動起動を オン にしました。
echo 次に Windows を起動（サインイン）したときから、ツールが自動で立ち上がります。
echo （黒い画面は最小化で開きます。タスクバーに出ているので、閉じないでください）
echo.
echo ※ ついでに「スリープしない」設定も確認してください（スリープすると外から開けません）。
echo ※ サインインしないと起動しません。PC を自動サインインにしておくと確実です。
goto end

:off
if exist "%LNK%" (
  del "%LNK%"
  echo 自動起動を オフ にしました。
) else (
  echo 自動起動は設定されていません（すでにオフです）。
)
goto end

:failon
echo 設定できませんでした。もう一度試すか、管理者として実行してください。

:end
echo.
pause
