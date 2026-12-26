@echo off
cd /d "%~dp0"
where ffmpeg >nul 2>nul || (echo Instala FFmpeg: winget install Gyan.FFmpeg & pause & exit /b 1)
call npm run setup || goto error
call npm run build || goto error
start "" http://localhost:8787
call npm start
goto :eof
:error
echo Fallo la instalacion. Usa Node.js 22 o superior.
pause
