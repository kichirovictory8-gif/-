@echo off
rem ============================================================
rem  Tailscale で研究室の外から開けるように、Windows ファイアウォールを許可する
rem  （ツールを動かしているPCで、1回だけ実行。Tailscale のアドレス 100.64.0.0/10 から、
rem    このツールの番号 8765 への接続だけを許可する。インターネット全体には公開しない）
rem ============================================================
net session >nul 2>&1
if errorlevel 1 (
  echo 管理者として実行し直します。
  echo 「このアプリがデバイスに変更を加えることを許可しますか」と出たら「はい」を押してください。
  set "JN_SELF=%~f0"
  powershell -NoProfile -Command "Start-Process -FilePath $env:JN_SELF -Verb RunAs"
  exit /b
)
netsh advfirewall firewall delete rule name="JikkenNote Tailscale" >nul 2>&1
netsh advfirewall firewall add rule name="JikkenNote Tailscale" dir=in action=allow protocol=TCP localport=8765 remoteip=100.64.0.0/10 profile=any >nul
if errorlevel 1 (
  echo 【失敗】許可できませんでした。管理者として実行されているか確認してください。
) else (
  echo 許可しました。Tailscale を起動した他のPCから、このPCのツールを開けます。
  echo （元に戻すとき：Windows の「セキュリティが強化された Windows Defender ファイアウォール」の
  echo   受信の規則から「JikkenNote Tailscale」を削除）
)
echo.
pause
