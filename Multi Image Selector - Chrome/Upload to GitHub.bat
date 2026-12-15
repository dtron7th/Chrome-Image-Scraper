@echo off
rem Copies this folder into your local clone of https://github.com/dtron7th/Chrome-Image-Scraper, then commits and pushes it.
rem Pushing a higher version in manifest.json + version.txt is what makes the extension offer an update.
title Upload Multi Image Selector to GitHub
set "CLONE=%USERPROFILE%\Documents\GitHub\Chrome-Image-Scraper"
set "DEST=%CLONE%\Multi Image Selector - Chrome"

if not exist "%CLONE%\.git" (
  echo The folder "%CLONE%" was not found.
  echo Clone Chrome-Image-Scraper in GitHub Desktop first, then run this again.
  pause
  exit /b 1
)

if /i not "%~dp0"=="%DEST%\" xcopy "%~dp0*" "%DEST%\" /E /I /Y /Q
cd /d "%CLONE%"

rem Use git if it's installed; otherwise the copy that comes with GitHub Desktop
where git >nul 2>&1
if errorlevel 1 (
  for /d %%D in ("%LOCALAPPDATA%\GitHubDesktop\app-*") do if exist "%%D\resources\app\git\cmd\git.exe" set "PATH=%%D\resources\app\git\cmd;%PATH%"
)
where git >nul 2>&1
if errorlevel 1 (
  echo The files are copied. Open GitHub Desktop to commit and push them.
  pause
  exit /b 1
)

set /p VER=<"%DEST%\version.txt"
git add -A
git commit -m "Multi Image Selector %VER%"
git push origin main
if errorlevel 1 (
  echo.
  echo The files are copied, but the upload did not go through.
  echo Open GitHub Desktop and press "Push origin" to finish.
  pause
  exit /b 1
)
echo.
echo Done - Multi Image Selector %VER% is on GitHub.
pause
