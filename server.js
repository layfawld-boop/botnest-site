const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, '..', 'botnest-private-data');
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');

fs.mkdirSync(PROJECTS_DIR, { recursive: true });
app.use(express.json({ limit: '5mb' }));
app.use(express.static(__dirname, { index: 'index.html' }));

function safePart(value) {
  const s = String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  if (!s) throw new Error('معرّف أو اسم ملف غير صالح');
  return s;
}
function projectDir(id) {
  const dir = path.join(PROJECTS_DIR, safePart(id));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function safeFilename(name) {
  const base = path.basename(String(name || '')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180);
  if (!base || base === '.' || base === '..') throw new Error('اسم الملف غير صالح');
  return base;
}
const storage = multer.diskStorage({
  destination(req, file, cb) {
    try { cb(null, projectDir(req.params.id)); } catch (e) { cb(e); }
  },
  filename(req, file, cb) {
    try { cb(null, safeFilename(file.originalname)); } catch (e) { cb(e); }
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024, files: 30 }
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'BotNest API' }));

// Safe placeholder: execution is intentionally delegated to an isolated runner,
// never to the public web process.
app.post('/api/projects/:id/start', (req, res) => {
  if (!process.env.BOTNEST_RUNNER_URL || !process.env.BOTNEST_RUNNER_TOKEN) {
    return res.status(503).json({ ok: false, code: 'RUNNER_NOT_CONFIGURED', error: 'محرك تشغيل البوتات غير مربوط حتى الآن. تم تجهيز الزر، وباقي ربط خادم التشغيل المعزول.' });
  }
  return res.status(501).json({ ok: false, code: 'RUNNER_ADAPTER_REQUIRED', error: 'تم ضبط بيانات محرك التشغيل لكن موصل التشغيل يحتاج إكمال.' });
});


app.post('/api/projects/:id/files', (req, res) => {
  upload.array('files', 30)(req, res, err => {
    if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'الحد الأقصى لحجم الملف 25MB' : err.message });
    res.json({ ok: true, files: (req.files || []).map(f => ({
      name: f.filename, size: f.size, mimeType: f.mimetype,
      isImage: /^image\//.test(f.mimetype)
    })) });
  });
});

app.put('/api/projects/:id/files/:name', (req, res) => {
  try {
    const name = safeFilename(req.params.name);
    if (typeof req.body.content !== 'string') return res.status(400).json({ error: 'محتوى الملف غير صالح' });
    fs.writeFileSync(path.join(projectDir(req.params.id), name), req.body.content, 'utf8');
    res.json({ ok: true, name });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.patch('/api/projects/:id/files/:name', (req, res) => {
  try {
    const oldName = safeFilename(req.params.name);
    const newName = safeFilename(req.body.newName);
    const dir = projectDir(req.params.id);
    const from = path.join(dir, oldName);
    const to = path.join(dir, newName);
    if (!fs.existsSync(from) || !fs.statSync(from).isFile()) return res.status(404).json({ error: 'الملف غير موجود' });
    if (fs.existsSync(to) && oldName !== newName) return res.status(409).json({ error: 'يوجد ملف بهذا الاسم' });
    if (oldName !== newName) fs.renameSync(from, to);
    res.json({ ok: true, name: newName });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.delete('/api/projects/:id/files/:name', (req, res) => {
  try {
    const name = safeFilename(req.params.name);
    const file = path.join(projectDir(req.params.id), name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'الملف غير موجود' });
    fs.unlinkSync(file);
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/projects/:id/files/:name', (req, res) => {
  try {
    const name = safeFilename(req.params.name);
    const file = path.join(projectDir(req.params.id), name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return res.status(404).json({ error: 'الملف غير موجود' });
    res.download(file, name);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/projects/:id/files', (req, res) => {
  try {
    const dir = projectDir(req.params.id);
    const files = fs.readdirSync(dir, { withFileTypes: true })
      .filter(x => x.isFile())
      .map(x => { const stat = fs.statSync(path.join(dir, x.name)); return { name:x.name, size:stat.size, modifiedAt:stat.mtime.toISOString() }; });
    res.json({ ok:true, files });
  } catch (e) { res.status(400).json({ error:e.message }); }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'حدث خطأ داخلي أثناء معالجة الطلب' });
});

app.listen(PORT, '0.0.0.0', () => console.log('BotNest API listening on ' + PORT));