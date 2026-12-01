@echo off
rem ============================================================
rem  起動の前に、GitHub から最新版を自動で取り込む
rem  （起動.bat ／ 起動（共有）.bat から呼ばれる。単独でダブルクリックしても更新だけできる）
rem  ・更新があれば、取り込む前に data\notebook.db を backup\before_update_日時.db にコピーする
rem  ・インターネットにつながらない／ツールが起動中／このPCの変更とぶつかる、などのときは
rem    何も変えずに、今の版のまま起動する（記録のデータには触れない）
rem ============================================================
setlocal
cd /d "%~dp0"

rem 更新した直後に起動.bat が読み直したときは、もう一度は確認しない
if defined JN_UPDATED goto done
rem Git の場所（PATH に無いときは、ふつうに入れたときの場所を使う）
set "GIT=git"
where git >nul 2>nul
if not errorlevel 1 goto hasgit
set "GIT=%ProgramFiles%\Git\cmd\git.exe"
if not exist "%GIT%" goto done
:hasgit
"%GIT%" rev-parse --is-inside-work-tree >nul 2>nul
if errorlevel 1 goto done

rem ---- ツールがすでに起動中なら、動いている版と食い違わないように更新しない ----
powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1', 8765); $c.Close(); exit 0 } catch { exit 1 }" >nul 2>nul
if not errorlevel 1 (
  echo ツールがすでに起動しているので、更新の確認はしません。
  goto done
)

echo 最新版があるか確認しています...
"%GIT%" -c credential.interactive=never fetch --quiet origin >nul 2>nul
if errorlevel 1 (
  echo GitHub につながらなかったので、今の版のまま起動します。
  goto done
)
rem GitHub にあって、このPCにまだ無い変更の数
set NEW=0
"%GIT%" rev-list --count HEAD..@{u} > "%TEMP%\jikken_note_new.txt" 2>nul
set /p NEW=<"%TEMP%\jikken_note_new.txt"
del "%TEMP%\jikken_note_new.txt" >nul 2>nul
if "%NEW%"=="" set NEW=0
if "%NEW%"=="0" (
  echo 最新版です。
  goto done
)

rem ---- 念のため、取り込む前にデータをバックアップ ----
if not exist "data\notebook.db" goto merge
if not exist backup mkdir backup
for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd_HHmmss"') do set TS=%%i
copy /y "data\notebook.db" "backup\before_update_%TS%.db" >nul
if errorlevel 1 (
  echo データのバックアップに失敗したので、更新せずに今の版のまま起動します。
  goto done
)

:merge
echo 新しい版を取り込んでいます（%NEW% 件の変更）...
rem 取り込みでこの bat 自身が書き換わっても大丈夫なように、取り込み後の処理は1つのかっこの中に書く
rem （かっこの中は、実行する前にまとめて読み込まれる）。更新したら 9 を返し、起動.bat が最初から読み直す
"%GIT%" merge --ff-only --quiet @{u} >nul 2>nul && (
  echo 最新版に更新しました。
  if defined TS echo （更新前のデータ：backup\before_update_%TS%.db）
  echo.
  if /i not "%~1"=="start" pause
  endlocal
  exit /b 9
)
echo 【注意】更新を取り込めませんでした。今の版のまま起動します（記録のデータは無事です）。
echo   このPCで書き換えたファイルが GitHub の変更とぶつかっている可能性があります。
echo   README.md の「困ったとき」を見るか、更新.bat を実行して表示を確認してください。

:done
echo.
if /i not "%~1"=="start" pause
endlocal
exit /b 0
