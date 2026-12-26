# LyricForge

## Uso local (Windows)
Requiere Node 22 o superior y FFmpeg (`winget install Gyan.FFmpeg`). Ejecuta `start-windows.bat` y abre http://localhost:8787.
Desarrollo: `npm run setup` y `npm run dev` (http://localhost:5173).

## Publicar en Render
1. Sube esta carpeta a un repositorio privado de GitHub.
2. En render.com: New > Blueprint y elige el repositorio.
3. Escribe una `APP_PASSWORD` larga cuando la pida. El usuario puede ser cualquiera.
4. Actualizar: sube los cambios a GitHub.

Plan gratuito: 512 MB, se duerme tras 15 min sin uso y BORRA canciones, proyectos y MP4. Solo para probar.
Persistente: plan Starter (7 USD/mes) más disco (0,25 USD/GB/mes) montado en `/var/data`; 5 GB ≈ 8,25 USD/mes.

## Variables
`APP_PASSWORD`, `DATA_DIR`, `PORT`, `RENDER_QUALITY=720`, `MAX_UPLOAD_MB`, `PYTHON`.

## Transcripción y remixes
Local: `py -m pip install -r server/requirements.txt`. La imagen de Render no incluye faster-whisper (pide más memoria).
Remixes: requiere `fpcalc` (incluido en la imagen Docker).

## Datos
`server/data`, `server/uploads`, `server/renders` (o dentro de `DATA_DIR`). Haz copias de seguridad.
