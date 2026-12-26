@echo off
setlocal
cd /d "%~dp0"
set "PYTHONPATH=%~dp0backend"
set "DOKKY_PYTHON=%~dp0.venv\Scripts\pythonw.exe"
if not exist "%DOKKY_PYTHON%" set "DOKKY_PYTHON=%LOCALAPPDATA%\DokkyDev\dokkyapp\venv\Scripts\pythonw.exe"
if not exist "%DOKKY_PYTHON%" (
    echo Python environment not found. See README.md for setup.
    pause
    exit /b 1
)
start "Dokky" "%DOKKY_PYTHON%" -m koddi.desktop.web_host --prefer-software
