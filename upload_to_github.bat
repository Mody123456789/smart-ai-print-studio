@echo off
setlocal
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\upload_to_github.ps1"
set "UPLOAD_EXIT_CODE=%ERRORLEVEL%"
if not "%UPLOAD_EXIT_CODE%"=="0" (
  echo.
  echo The upload did not finish. Read the message above and try again.
)
echo.
pause
exit /b %UPLOAD_EXIT_CODE%
