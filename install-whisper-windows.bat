@echo off
cd /d "%~dp0"
py -m pip install -r server\requirements.txt
if errorlevel 1 python -m pip install -r server\requirements.txt
if errorlevel 1 (
  echo No se pudo instalar faster-whisper. Comprueba Python y vuelve a intentarlo.
  pause
  exit /b 1
)
echo Transcripcion local instalada. Reinicia LyricForge y usa el boton Transcribir con IA local.
pause
