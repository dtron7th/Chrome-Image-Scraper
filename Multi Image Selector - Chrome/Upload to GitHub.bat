@echo off
rem Uploads this folder to https://github.com/dtron7th/Multi-Image-Selector (branch main).
rem Pushing a higher version in manifest.json + version.txt is what makes the extension offer an update.
cd /d "%~dp0"
title Upload Multi Image Selector to GitHub
set REPO=https://github.com/dtron7th/Multi-Image-Selector.git

rem Use git if it's installed; otherwise the copy that comes with GitHub Desktop
where git >nul 2>&1
if errorlevel 1 (
  for /d %%D in ("%LOCALAPPDATA%\GitHubDesktop\app-*") do if exist "%%D\resources\app\git\cmd\git.exe" set "PATH=%%D\resources\app\git\cmd;%PATH%"
)
where git >nul 2>&1
if errorlevel 1 (
  echo Git was not found. Install GitHub Desktop or Git for Windows and run this again.
  pause
  exit /b 1
)

if not exist ".git" (
  echo Setting up the folder for GitHub...
  git init
  git remote add origin %REPO%
  git branch -M main
)

git config user.name >nul 2>&1 || git config user.name "dtron7th"
git config user.email >nul 2>&1 || git config user.email "dtron7th@users.noreply.github.com"

set /p VER=<version.txt
echo.
echo Uploading Multi Image Selector %VER% ...
git add -A
git commit -m "Multi Image Selector %VER%"
git push -u origin main
if errorlevel 1 (
  echo.
  echo The upload did not go through. Check that the public repository
  echo "Multi-Image-Selector" exists on your GitHub account and is empty the first time,
  echo then run this again. You can also open this folder in GitHub Desktop and press "Push origin".
  pause
  exit /b 1
)
echo.
echo Done - Multi Image Selector %VER% is on GitHub.
pause
