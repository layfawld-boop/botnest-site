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

const crypto = require('crypto');
const DISCORD_API = 'https://discord.com/api/v10';
const APP_URL = process.env.APP_URL || 'https://botnest-web-production.up.railway.app';
const COOKIE_NAME = 'botnest_session';
function b64(value) { return Buffer.from(value).toString('base64url'); }
function sign(value) { return crypto.createHmac('sha256', process.env.SESSION_SECRET || '').update(value).digest('base64url'); }
function signed(value) { const body = b64(JSON.stringify(value)); return body + '.' + sign(body); }
function unsign(value) {
  if (!value || !process.env.SESSION_SECRET) return null;
  const [body, signature] = value.split('.');
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(body));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) return null;
  try { const data = JSON.parse(Buffer.from(body, 'base64url').toString()); return data.exp > Date.now() ? data : null; } catch { return null; }
}
function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').map(v => v.trim()).filter(Boolean).map(v => {
    const i = v.indexOf('='); return [v.slice(0, i), decodeURIComponent(v.slice(i + 1))];
  }));
}
function setCookie(res, name, value, maxAge) {
  res.append('Set-Cookie', name + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + maxAge);
}
function clearCookie(res, name) { res.append('Set-Cookie', name + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'); }
function requireAuth(req, res, next) {
  const session = unsign(cookies(req)[COOKIE_NAME]);
  if (!session) return res.status(401).json({ ok:false, error:'سجّل دخولك بحساب Discord أولاً' });
  req.discordUser = session.user;
  next();
}
app.get('/auth/discord', (req, res) => {
  if (!process.env.DISCORD_CLIENT_ID || !process.env.DISCORD_CLIENT_SECRET || !process.env.SESSION_SECRET) return res.status(503).send('إعداد تسجيل دخول Discord غير مكتمل على الخادم.');
  const state = crypto.randomBytes(24).toString('hex');
  setCookie(res, 'botnest_oauth_state', signed({ state, exp: Date.now() + 10 * 60 * 1000 }), 600);
  const params = new URLSearchParams({ client_id:process.env.DISCORD_CLIENT_ID, response_type:'code', redirect_uri:process.env.DISCORD_REDIRECT_URI || APP_URL + '/auth/discord/callback', scope:'identify', state });
  res.redirect('https://discord.com/oauth2/authorize?' + params.toString());
});
app.get('/auth/discord/callback', async (req, res) => {
  try {
    const saved = unsign(cookies(req).botnest_oauth_state);
    clearCookie(res, 'botnest_oauth_state');
    if (!saved || saved.state !== req.query.state || !req.query.code) return res.status(400).send('فشل التحقق من تسجيل الدخول. حاول مرة ثانية.');
    const redirectUri = process.env.DISCORD_REDIRECT_URI || APP_URL + '/auth/discord/callback';
    const tokenResponse = await fetch(DISCORD_API + '/oauth2/token', {
      method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({ client_id:process.env.DISCORD_CLIENT_ID, client_secret:process.env.DISCORD_CLIENT_SECRET, grant_type:'authorization_code', code:req.query.code, redirect_uri:redirectUri })
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) throw new Error('تعذر تبادل رمز Discord');
    const userResponse = await fetch(DISCORD_API + '/users/@me', { headers:{Authorization:'Bearer ' + tokenData.access_token} });
    const user = await userResponse.json();
    if (!userResponse.ok || !user.id) throw new Error('تعذر قراءة حساب Discord');
    setCookie(res, COOKIE_NAME, signed({ user:{ id:user.id, username:user.username, global_name:user.global_name || user.username, avatar:user.avatar }, exp:Date.now() + 7 * 24 * 60 * 60 * 1000 }), 7 * 24 * 60 * 60);
    res.redirect('/');
  } catch (error) { console.error('Discord OAuth failed:', error.message); res.status(502).send('تعذر تسجيل الدخول عبر Discord. ارجع وحاول مرة ثانية.'); }
});
app.get('/auth/logout', (req, res) => { clearCookie(res, COOKIE_NAME); res.redirect('/'); });
app.get('/api/me', (req, res) => {
  const session = unsign(cookies(req)[COOKIE_NAME]);
  res.json({ authenticated:!!session, user:session?.user || null });
});
app.use('/api', (req, res, next) => req.path === '/health' || req.path === '/me' ? next() : requireAuth(req, res, next));


function safePart(value) {
  const s = String(value || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  if (!s) throw new Error('معرّف أو اسم ملف غير صالح');
  return s;
}
function projectDir(id, userId) {
  const dir = path.join(PROJECTS_DIR, safePart(userId), safePart(id));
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
    try { cb(null, projectDir(req.params.id, req.discordUser.id)); } catch (e) { cb(e); }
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