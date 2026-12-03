@echo off
setlocal EnableExtensions

cd /d "%~dp0"

set "NO_PAUSE=0"

:parse_args
if "%~1"=="" goto :args_done
if /I "%~1"=="--no-pause" set "NO_PAUSE=1"
shift
goto :parse_args

:args_done
echo ======================================================================
echo  SmartPrint AI - Windows Installer Build Pipeline
echo ======================================================================

call :find_python
if not defined PYTHON_EXE goto :no_python
echo [INFO] Using Python: %PYTHON_EXE%

where npm >nul 2>&1
if errorlevel 1 goto :no_npm

"%PYTHON_EXE%" -m PyInstaller --version >nul 2>&1
if errorlevel 1 goto :no_pyinstaller

echo [1/4] Building desktop bundle via scripts\build_desktop.py...
"%PYTHON_EXE%" scripts\build_desktop.py
set "BUILD_RC=%errorlevel%"
if not "%BUILD_RC%"=="0" goto :build_failed

echo [2/4] Verifying desktop executable bundle...
if not exist "dist\SmartPrintStudio\SmartPrintStudio.exe" goto :missing_desktop_exe
echo       [OK] Verified dist\SmartPrintStudio\SmartPrintStudio.exe

echo [3/4] Locating Inno Setup 6 compiler (ISCC.exe)...
call :find_iscc
if defined ISCC_EXE goto :iscc_ready

echo       [INFO] Inno Setup 6 not found. Attempting installation via winget...
where winget >nul 2>&1
if errorlevel 1 goto :iscc_missing
winget install -e --id JRSoftware.InnoSetup --accept-source-agreements --accept-package-agreements
call :find_iscc
if not defined ISCC_EXE goto :iscc_missing

:iscc_ready
echo       [OK] Using ISCC: %ISCC_EXE%

echo [4/4] Compiling Windows installer with Inno Setup 6...
"%ISCC_EXE%" "installer\SmartPrintAI.iss"
set "ISCC_RC=%errorlevel%"
if not "%ISCC_RC%"=="0" goto :iscc_failed

set "INSTALLER_REL=dist\installer\SmartPrintAI-Setup-2.0.0.exe"
if not exist "%INSTALLER_REL%" goto :missing_installer

call :print_installer_summary "%INSTALLER_REL%"
if "%NO_PAUSE%"=="0" explorer /select,"%CD%\%INSTALLER_REL%"
call :maybe_pause
exit /b 0

:find_python
set "PYTHON_EXE="
if exist ".venv\Scripts\python.exe" set "PYTHON_EXE=.venv\Scripts\python.exe"
if defined PYTHON_EXE goto :eof
for /f "delims=" %%I in ('where python 2^>nul') do call :set_if_empty PYTHON_EXE "%%~I"
goto :eof

:find_iscc
set "ISCC_EXE="
for /f "delims=" %%I in ('where iscc 2^>nul') do call :set_if_empty ISCC_EXE "%%~I"
if defined ISCC_EXE goto :eof
if exist "%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe" set "ISCC_EXE=%ProgramFiles(x86)%\Inno Setup 6\ISCC.exe"
if defined ISCC_EXE goto :eof
if exist "%ProgramFiles%\Inno Setup 6\ISCC.exe" set "ISCC_EXE=%ProgramFiles%\Inno Setup 6\ISCC.exe"
if defined ISCC_EXE goto :eof
if exist "%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe" set "ISCC_EXE=%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe"
goto :eof

:set_if_empty
if defined %~1 goto :eof
set "%~1=%~2"
goto :eof

:print_installer_summary
for %%F in ("%~1") do call :emit_summary "%%~fF" "%%~zF"
goto :eof

:emit_summary
set "OUT_PATH=%~1"
set "OUT_BYTES=%~2"
set /a OUT_MB=%OUT_BYTES% / 1048576
set /a OUT_REM=(%OUT_BYTES% %% 1048576) * 10 / 1048576
echo.
echo ======================================================================
echo [INSTALLER_BUILD_SUCCESS]
echo Installer : %OUT_PATH%
echo Size      : %OUT_BYTES% bytes (~%OUT_MB%.%OUT_REM% MB)
echo ======================================================================
goto :eof

:maybe_pause
if "%NO_PAUSE%"=="0" pause
goto :eof

:no_python
echo [FAIL] Python was not found at .venv\Scripts\python.exe or on PATH.
echo        Create the virtual environment or install Python 3.10+ and retry.
call :maybe_pause
exit /b 1

:no_npm
echo [FAIL] npm was not found on PATH.
echo        Install Node.js (which includes npm) and ensure it is on PATH.
call :maybe_pause
exit /b 1

:no_pyinstaller
echo [FAIL] PyInstaller is not installed for %PYTHON_EXE%.
echo        Install it with: "%PYTHON_EXE%" -m pip install pyinstaller
call :maybe_pause
exit /b 1

:build_failed
echo [FAIL] scripts\build_desktop.py exited with code %BUILD_RC%.
call :maybe_pause
exit /b %BUILD_RC%

:missing_desktop_exe
echo [FAIL] Expected desktop executable not found: dist\SmartPrintStudio\SmartPrintStudio.exe
call :maybe_pause
exit /b 1

:iscc_missing
echo [FAIL] Inno Setup 6 (ISCC.exe) could not be found or installed automatically.
echo        Please download and install Inno Setup 6 manually from:
echo        https://jrsoftware.org/isdl.php
call :maybe_pause
exit /b 1

:iscc_failed
echo [FAIL] Inno Setup compilation failed with exit code %ISCC_RC%.
call :maybe_pause
exit /b %ISCC_RC%

:missing_installer
echo [FAIL] Expected installer executable not found: dist\installer\SmartPrintAI-Setup-2.0.0.exe
call :maybe_pause
exit /b 1
