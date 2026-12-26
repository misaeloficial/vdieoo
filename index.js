import express from 'express';
import cors from 'cors';
import multer from 'multer';
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const base = process.env.DATA_DIR || __dirname;
const root = path.join(base, 'data');
const uploads = path.join(base, 'uploads');
const renders = path.join(base, 'renders');
// Se guardan rutas; si la carpeta se mueve, se resuelven por nombre de archivo.
const stored = (p) => !p ? '' : fs.existsSync(p) ? p : path.join(uploads, p.split(/[\\/]/).pop());
for (const dir of [root, uploads, renders]) fs.mkdirSync(dir, { recursive: true });
const db = new Database(path.join(root, 'lyricforge.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS songs (id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL, audio_path TEXT NOT NULL, lyrics TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, fingerprint TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, title TEXT NOT NULL, song_id TEXT, video_path TEXT, lyrics TEXT NOT NULL DEFAULT '[]', style TEXT NOT NULL DEFAULT 'kinetic', aspect TEXT NOT NULL DEFAULT '9:16', updated_at TEXT NOT NULL);`);

try { db.exec("ALTER TABLE songs ADD COLUMN fingerprint TEXT NOT NULL DEFAULT ''"); } catch {}

const app = express();
const style0 = (req, p) => safeName(req.body.style || p.style);
const password = process.env.APP_PASSWORD || '';
if (process.env.NODE_ENV === 'production' && !password) { console.error('Define APP_PASSWORD antes de publicar.'); process.exit(1); }
const sha = (s) => crypto.createHash('sha256').update(s).digest();
app.use((req, res, next) => {
  if (!password || req.path === '/api/health') return next();
  const given = Buffer.from((req.headers.authorization || '').split(' ')[1] || '', 'base64').toString();
  if (crypto.timingSafeEqual(sha(given.slice(given.indexOf(':') + 1)), sha(password))) return next();
  res.set('WWW-Authenticate', 'Basic realm="LyricForge"').status(401).send('Introduce la contraseña.');
});
if (!password) app.use(cors({ origin: /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/ }));
const jobs = new Map(); let running = false;
// Las tareas largas responden al instante y se consultan por id (evita cortes del proxy).
function startJob(res, task) {
  if (running) return res.status(409).json({ error: 'Ya hay una tarea en proceso. Espera a que termine.' });
  running = true; const jobId = crypto.randomUUID(); jobs.set(jobId, { status: 'running' });
  task().then(result => jobs.set(jobId, { status: 'done', result }), e => jobs.set(jobId, { status: 'error', error: e.message })).finally(() => { running = false; });
  res.status(202).json({ jobId });
}
app.get('/api/jobs/:id', (req, res) => jobs.has(req.params.id) ? res.json(jobs.get(req.params.id)) : res.status(404).json({ error: 'La tarea se perdió (el servidor se reinició). Vuelve a intentarlo.' }));
app.use(express.json({ limit: '8mb' }));
app.use('/renders', express.static(renders));
const storage = multer.diskStorage({ destination: (_req, _file, cb) => cb(null, uploads), filename: (_req, file, cb) => cb(null, `${Date.now()}-${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase()}`) });
const upload = multer({ storage, limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 1024) * 1024 * 1024 } });
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const hashFile = (p) => new Promise((resolve, reject) => { const h = crypto.createHash('sha256'); const s = fs.createReadStream(p); s.on('data', d => h.update(d)); s.on('error', reject); s.on('end', () => resolve(h.digest('hex'))); });
const safeName = (s) => String(s || 'lyric-video').replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'lyric-video';
async function chromaprint(file) {
  try {
    const { stdout } = await execFileAsync('fpcalc', ['-raw', '-length', '0', file], { timeout: 120000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
    const line = stdout.split(/\r?\n/).find(x => x.startsWith('FINGERPRINT='));
    return line ? line.slice('FINGERPRINT='.length).trim() : '';
  } catch { return ''; }
}
function fingerprintSimilarity(a, b) {
  const A = String(a || '').split(',').filter(Boolean).map(Number), B = String(b || '').split(',').filter(Boolean).map(Number);
  if (A.length < 8 || B.length < 8) return {score:0,offset:0};
  let best={score:0,offset:0};
  // Search offsets so a clip from the middle of a song can match its parent recording.
  const maxOffset=Math.max(0,Math.min(A.length,B.length));
  for (let offset=-maxOffset+8; offset<=maxOffset-8; offset+=2) {
    const pairs=[]; for(let i=0;i<A.length;i++){const j=i+offset;if(j>=0&&j<B.length)pairs.push([A[i]>>>0,B[j]>>>0]);}
    if(pairs.length < Math.max(24, Math.floor(Math.min(A.length,B.length)*0.35))) continue;
    let bits=0,total=0; for(const [x,y] of pairs){let v=(x^y)>>>0; while(v){bits++;v&=v-1;} total+=32;}
    const score=1-bits/total; if(score>best.score)best={score,offset};
  }
  return {score:Number(best.score.toFixed(3)),offset:best.offset};
}

app.get('/api/health', async (_req, res) => {
  let ffmpeg = false; let version = '';
  try { const { stdout } = await execFileAsync('ffmpeg', ['-version']); ffmpeg = true; version = stdout.split('\n')[0]; } catch {}
  res.json({ ok: true, ffmpeg, ffmpegVersion: version, storage: 'local' });
});
app.get('/api/songs', (_req, res) => res.json(db.prepare('SELECT id, hash, name, lyrics, created_at as createdAt FROM songs ORDER BY created_at DESC').all().map(x => ({...x, lyrics: JSON.parse(x.lyrics)}))));
app.post('/api/songs', upload.single('audio'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Selecciona un archivo de audio.' });
  try {
    const hash = await hashFile(req.file.path);
    const existing = db.prepare('SELECT * FROM songs WHERE hash = ?').get(hash);
    if (existing) { fs.unlinkSync(req.file.path); return res.json({ id: existing.id, hash: existing.hash, name: existing.name, lyrics: JSON.parse(existing.lyrics), reused: true }); }
    const fingerprint = await chromaprint(req.file.path);
    let match = null;
    if (fingerprint) {
      const candidates = db.prepare("SELECT * FROM songs WHERE fingerprint != ''").all();
      for (const candidate of candidates) {
        const comparison = fingerprintSimilarity(fingerprint, candidate.fingerprint);
        if (comparison.score > (match?.score || 0)) match = {candidate, ...comparison};
      }
      if (!match || match.score < 0.78) match = null;
    }
    const inheritedLyrics = match ? match.candidate.lyrics : '[]';
    const song = { id: id(), hash, name: req.body.name || path.parse(Buffer.from(req.file.originalname, 'latin1').toString('utf8')).name, audio_path: req.file.path, lyrics: inheritedLyrics, fingerprint, created_at: now() };
    db.prepare('INSERT INTO songs (id,hash,name,audio_path,lyrics,created_at,fingerprint) VALUES (@id,@hash,@name,@audio_path,@lyrics,@created_at,@fingerprint)').run(song);
    res.json({ id: song.id, hash, name: song.name, lyrics: JSON.parse(song.lyrics), reused: false, possibleMatch: match ? { songId: match.candidate.id, name: match.candidate.name, similarity: match.score, offset: match.offset } : null, fingerprintAvailable: Boolean(fingerprint) });
  } catch (e) { res.status(500).json({ error: `No se pudo guardar la canción: ${e.message}` }); }
});
app.post('/api/songs/:id/transcribe', async (req, res) => {
  const song = db.prepare('SELECT * FROM songs WHERE id = ?').get(req.params.id);
  if (!song) return res.status(404).json({ error: 'Canción no encontrada.' });
  if (!fs.existsSync(stored(song.audio_path))) return res.status(404).json({ error: 'No se encontró el archivo de audio original.' });
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  startJob(res, async () => {
    try {
      const { stdout } = await execFileAsync(python, [path.join(__dirname, 'transcribe.py'), stored(song.audio_path)], { timeout: 30 * 60 * 1000, maxBuffer: 20 * 1024 * 1024, windowsHide: true });
      const result = JSON.parse(stdout);
      db.prepare('UPDATE songs SET lyrics = ? WHERE id = ?').run(JSON.stringify(result.lyrics), song.id);
      return { lyrics: result.lyrics, model: result.model };
    } catch (e) { throw new Error(`No se pudo transcribir. ¿Está instalado faster-whisper? ${String(e.stderr || e.message).slice(-600)}`); }
  });
});

app.post('/api/songs/:id/align', async (req, res) => {
  const song = db.prepare('SELECT * FROM songs WHERE id = ?').get(req.params.id);
  if (!song) return res.status(404).json({error:'Canción no encontrada.'});
  const lyrics = Array.isArray(req.body.lyrics) ? req.body.lyrics : JSON.parse(song.lyrics || '[]');
  if (!lyrics.length) return res.status(400).json({error:'Pega o transcribe la letra antes de alinear.'});
  const tmp = path.join(root, `${id()}.lyrics.json`);
  fs.writeFileSync(tmp, JSON.stringify(lyrics), 'utf8');
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  startJob(res, async () => {
    try {
      const {stdout} = await execFileAsync(python, [path.join(__dirname,'align_existing.py'), stored(song.audio_path), tmp], {timeout:30*60*1000,maxBuffer:20*1024*1024,windowsHide:true});
      const result = JSON.parse(stdout);
      db.prepare('UPDATE songs SET lyrics=? WHERE id=?').run(JSON.stringify(result.lyrics),song.id);
      return result;
    } catch(e) { throw new Error(`No se pudo alinear. ¿Está instalado faster-whisper? ${String(e.stderr||e.message).slice(-600)}`); }
    finally { fs.rmSync(tmp,{force:true}); }
  });
});

app.put('/api/songs/:id/lyrics', (req, res) => {
  const song = db.prepare('SELECT * FROM songs WHERE id = ?').get(req.params.id);
  if (!song) return res.status(404).json({ error: 'Canción no encontrada.' });
  const lyrics = Array.isArray(req.body.lyrics) ? req.body.lyrics : [];
  db.prepare('UPDATE songs SET lyrics = ? WHERE id = ?').run(JSON.stringify(lyrics), song.id);
  res.json({ ok: true, lyrics });
});
app.get('/api/projects', (_req, res) => res.json(db.prepare('SELECT id,title,song_id as songId,(video_path IS NOT NULL) as hasVideo,lyrics,style,aspect,updated_at as updatedAt FROM projects ORDER BY updated_at DESC').all().map(p => ({...p, lyrics: JSON.parse(p.lyrics)}))));
app.post('/api/projects', (req, res) => {
  const p = { id: id(), title: req.body.title || 'Nuevo lyric video', song_id: req.body.songId || null, video_path: db.prepare('SELECT video_path FROM projects WHERE id=?').get(req.body.copyVideoFrom || '')?.video_path || null, lyrics: JSON.stringify(req.body.lyrics || []), style: req.body.style || 'kinetic', aspect: req.body.aspect || '9:16', updated_at: now() };
  db.prepare('INSERT INTO projects (id,title,song_id,video_path,lyrics,style,aspect,updated_at) VALUES (@id,@title,@song_id,@video_path,@lyrics,@style,@aspect,@updated_at)').run(p);
  res.json({...p, lyrics: JSON.parse(p.lyrics), songId:p.song_id, video_path:undefined, hasVideo:Boolean(p.video_path), updatedAt:p.updated_at});
});
app.put('/api/projects/:id', (req, res) => {
  const old = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!old) return res.status(404).json({error:'Proyecto no encontrado.'});
  const p = { ...old, title: req.body.title ?? old.title, song_id: req.body.songId ?? old.song_id, video_path: old.video_path, lyrics: JSON.stringify(req.body.lyrics ?? JSON.parse(old.lyrics)), style: req.body.style ?? old.style, aspect: req.body.aspect ?? old.aspect, updated_at: now() };
  db.prepare('UPDATE projects SET title=@title,song_id=@song_id,video_path=@video_path,lyrics=@lyrics,style=@style,aspect=@aspect,updated_at=@updated_at WHERE id=@id').run(p);
  res.json({...p, lyrics:JSON.parse(p.lyrics), songId:p.song_id, video_path:undefined, hasVideo:Boolean(p.video_path), updatedAt:p.updated_at});
});
app.post('/api/projects/:id/video', upload.single('video'), (req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({error:'Proyecto no encontrado.'});
  if (!req.file) return res.status(400).json({error:'Selecciona un video.'});
  db.prepare('UPDATE projects SET video_path=?,updated_at=? WHERE id=?').run(req.file.path, now(), p.id);
  res.json({ok:true, videoName:req.file.originalname});
});
app.post('/api/projects/:id/render', async (req, res) => {
  const p = db.prepare('SELECT * FROM projects WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({error:'Proyecto no encontrado.'});
  const song = p.song_id ? db.prepare('SELECT * FROM songs WHERE id=?').get(p.song_id) : null;
  const videoPath = stored(p.video_path);
  if (!song) return res.status(400).json({error:'Primero añade una canción al proyecto.'});
  if (!videoPath || !fs.existsSync(videoPath)) return res.status(400).json({error:'Primero sube un video de fondo al proyecto.'});
  try { await execFileAsync('ffmpeg', ['-version']); } catch { return res.status(503).json({error:'FFmpeg no está instalado o no está disponible en PATH. Instálalo y reinicia el servidor.'}); }
  const lyrics = Array.isArray(req.body.lyrics) ? req.body.lyrics : JSON.parse(p.lyrics || '[]');
  const aspect = req.body.aspect || p.aspect || '9:16';
  const start = Math.max(0, Number(req.body.start || 0));
  const end = Number(req.body.end || 0);
  if (!Number.isFinite(end) || end <= start) return res.status(400).json({error:'El final del fragmento debe ser mayor que el inicio.'});
  const duration = end - start;
  const out = path.join(renders, `${safeName(p.title)}-${style0(req, p)}-${Date.now()}.mp4`);
  const ass = path.join(renders, `${path.basename(out, '.mp4')}.ass`);
  const normalized = lyrics.filter(l => String(l.text || '').trim() && Number(l.end) > Number(l.start)).map(l => ({...l, start: Math.max(0, Number(l.start)-start), end: Math.min(duration, Number(l.end)-start), wordTimings: Array.isArray(l.wordTimings) ? l.wordTimings.map(w => ({...w,start:Number(w.start)-start,end:Number(w.end)-start})).filter(w=>w.end>0&&w.start<duration) : []})).filter(l => l.end > l.start);
  const style = req.body.style || p.style || 'kinetic';
  const fontSize = style === 'minimal' ? 34 : style === 'cinematic' ? 40 : style === 'nostalgia' ? 42 : style === 'futuristic' ? 48 : style === 'drop' ? 56 : 52;
  const primary = style === 'futuristic' ? '&H00FFCC55' : style === 'nostalgia' ? '&H00D6D8FF' : style === 'minimal' ? '&H00FFFFFF' : '&H00FFFFFF';
  const bold = style === 'minimal' || style === 'cinematic' || style === 'nostalgia' ? 0 : 1;
  const assTime = (sec) => { const cs = Math.max(0, Math.round(Number(sec || 0) * 100)); return `${Math.floor(cs/360000)}:${String(Math.floor((cs%360000)/6000)).padStart(2,'0')}:${String(Math.floor((cs%6000)/100)).padStart(2,'0')}.${String(cs%100).padStart(2,'0')}`; };
  const assEsc = (t) => String(t).replace(/\\/g, '\\\\').replace(/{/g, '\\{').replace(/}/g, '\\}').replace(/\r?\n/g, '\\N');
  const header = `[Script Info]\nScriptType: v4.00+\nPlayResX: ${aspect === '16:9' ? 1920 : 1080}\nPlayResY: ${aspect === '16:9' ? 1080 : 1920}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,Arial,${fontSize},${primary},&H000000FF,&H00101010,&H64000000,${bold},0,1,3,1,2,80,80,${aspect === '16:9' ? 90 : 170},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
  const events = normalized.flatMap((l) => {
    const words = String(l.text).trim().split(/\s+/).filter(Boolean);
    const total = Math.max(0.12, l.end-l.start);
    const weights = words.map(w => Math.max(1, w.replace(/[^\p{L}\p{N}]/gu,'').length));
    const weightSum = weights.reduce((a,b)=>a+b,0) || 1;
    if (style === 'kinetic' || style === 'drop') {
      const aligned = Array.isArray(l.wordTimings) && l.wordTimings.length ? l.wordTimings : null;
      let cursor=l.start;
      return (aligned || words.map((word, wi) => { const wordDur=wi===words.length-1?total-(cursor-l.start):total*weights[wi]/weightSum; const item={text:word,start:cursor,end:cursor+wordDur}; cursor+=wordDur; return item; })).map((wordData, wi) => {
        const word=wordData.text; const startAt=Math.max(l.start,Number(wordData.start)); const wordEnd=Math.min(l.end,Number(wordData.end));
        const anim = style === 'kinetic'
          ? `{\\fscx58\\fscy58\\blur3\\frz${wi%2===0?-4:4}\\t(0,90,\\fscx118\\fscy118\\blur0\\frz0)\\t(90,180,\\fscx100\\fscy100)}`
          : `{\\fscx35\\fscy35\\blur5\\frz${wi%2===0?-8:8}\\t(0,110,\\fscx128\\fscy128\\blur0\\frz0)\\t(110,240,\\fscx100\\fscy100)}`;
        return `Dialogue: 1,${assTime(startAt)},${assTime(Math.max(startAt+0.08,wordEnd))},Default,,0,0,0,,${anim}${assEsc(word)}`;
      });
    }
    let anim='\\fad(180,120)';
    if(style==='cinematic') anim='\\fad(420,220)\\blur1\\t(0,360,\\blur0)\\fscx96\\fscy96\\t(0,360,\\fscx100\\fscy100)';
    if(style==='futuristic') anim='\\blur4\\bord5\\t(0,260,\\blur0\\bord3)\\fscx88\\fscy88\\t(0,220,\\fscx106\\fscy106)';
    if(style==='nostalgia') anim='\\fad(600,450)\\blur2\\t(200,650,\\blur0.4)\\fscx98\\fscy98';
    if(style==='minimal') anim='\\fad(220,180)\\fscx102\\fscy102\\t(0,180,\\fscx100\\fscy100)';
    return [`Dialogue: 0,${assTime(l.start)},${assTime(l.end)},Default,,0,0,0,,{${anim}}${assEsc(l.text)}`];
  }).flat().join('\n');
  fs.writeFileSync(ass, header + events + '\n', 'utf8');
  const subtitlePath = ass.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
  const [W, H] = (aspect === '16:9' ? [1920, 1080] : [1080, 1920]).map(v => process.env.RENDER_QUALITY === '720' ? v * 2 / 3 : v);
  const force = aspect === '16:9' ? `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1` : `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
  const visualFx = style === 'cinematic' ? ',vignette=PI/5,eq=contrast=1.06:saturation=1.08' :
    style === 'futuristic' ? ',eq=contrast=1.12:saturation=1.32,unsharp=5:5:0.45:3:3:0.0' :
    style === 'nostalgia' ? ',colorbalance=rs=0.035:gs=0.012:bs=-0.035,vignette=PI/4,gblur=sigma=0.22' :
    style === 'minimal' ? ',eq=contrast=1.02:saturation=0.96' :
    style === 'drop' ? ',eq=contrast=1.16:saturation=1.22,unsharp=5:5:0.65:3:3:0.0' : ',eq=contrast=1.08:saturation=1.12';
  const vf = `${force}${visualFx},subtitles='${subtitlePath}'`;
  const args = ['-y','-stream_loop','-1','-i',videoPath,'-ss',String(start),'-i',stored(song.audio_path),'-t',String(duration),'-vf',vf,'-map','0:v:0','-map','1:a:0','-c:v','libx264','-preset','veryfast','-threads','2','-pix_fmt','yuv420p','-crf','20','-c:a','aac','-b:a','192k','-shortest','-movflags','+faststart',out];
  startJob(res, () => new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, {stdio:['ignore','ignore','pipe']}); let err = '';
    child.stderr.on('data', d => { err = (err + d).slice(-12000); });
    child.on('error', e => reject(new Error(`No se pudo iniciar FFmpeg: ${e.message}`)));
    child.on('close', code => {
      fs.rmSync(ass, { force: true });
      if (code !== 0) { fs.rmSync(out, { force: true }); console.error(err); return reject(new Error('FFmpeg no pudo exportar el video (archivo incompatible o memoria insuficiente).')); }
      resolve({ file: `/renders/${path.basename(out)}`, filename: path.basename(out), watermark: false });
    });
  }));
});
app.get('/api/renders', (_req, res) => res.json(fs.readdirSync(renders).filter(f => f.endsWith('.mp4')).map(f => ({ file: `/renders/${f}`, filename: f, t: fs.statSync(path.join(renders, f)).mtimeMs })).sort((a, b) => b.t - a.t)));
const dist = path.join(__dirname, '..', 'client', 'dist');
app.use(express.static(dist));
app.use((err, _req, res, _next) => res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 500).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'El archivo supera el tamaño permitido.' : 'Error interno del servidor.' }));
const port = Number(process.env.PORT || 8787);
app.listen(port, () => console.log(`LyricForge API listening on http://localhost:${port}`));
