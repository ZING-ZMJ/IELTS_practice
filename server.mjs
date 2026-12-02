#!/usr/bin/env node
// IELTS 口语练习记录 — 本地服务（零依赖，Node >= 18）。
// 只监听 127.0.0.1，不对外网暴露。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { transcribeWav, isReady as sttReady } from './stt/stt.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// 加载 .env（零依赖）。已存在于 process.env 的变量优先（可用真实环境覆盖）。
(function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  try {
    const txt = fs.readFileSync(envPath, 'utf8');
    for (const line of txt.split('\n')) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
      }
    }
  } catch {}
})();

const APP_DIR = path.join(__dirname, 'app');
const RECORDS_DIR = path.join(__dirname, 'records');
const AUDIO_DIR = path.join(RECORDS_DIR, 'audio');
const INDEX_FILE = path.join(RECORDS_DIR, 'index.json');

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);
const MAX_BODY = 30 * 1024 * 1024; // 30MB（含 base64 音频）
const NO_OPEN = process.argv.includes('--no-open');
const LOG_REQUESTS = process.env.LOG_REQUESTS === '1'; // 默认关闭访问日志，排查问题时可开启

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.webm': 'audio/webm',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------- 存储 ----------

function ensureDirs() {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
  if (!fs.existsSync(INDEX_FILE)) fs.writeFileSync(INDEX_FILE, '[]', 'utf8');
}

function readRecords() {
  try {
    const arr = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeRecords(records) {
  fs.writeFileSync(INDEX_FILE, JSON.stringify(records, null, 2), 'utf8');
}

function safeId(s) {
  return typeof s === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : null;
}

function fmt(n) {
  return n === undefined || n === null || n === '' ? '—' : String(n);
}

function recordToMarkdown(r) {
  const s = r.scores || {};
  const L = [];
  L.push('# IELTS Practice Record', '');
  L.push(`- **Date**: ${r.createdAt || ''}`);
  L.push(`- **Mode**: ${r.mode || ''}`);
  L.push(`- **ID**: ${r.id}`, '');
  L.push('## Question', '', r.question || '—', '');
  L.push('## My Answer (transcript)', '', r.transcript || '—', '');
  L.push('## Scores', '', '| Criterion | Band |', '|---|---|',
    `| Fluency & Coherence | ${fmt(s.fluency)} |`,
    `| Lexical Resource | ${fmt(s.lexical)} |`,
    `| Grammar | ${fmt(s.grammar)} |`,
    `| Pronunciation | ${fmt(s.pronunciation)} |`,
    `| **Overall** | **${fmt(s.overall)}** |`, '');
  L.push('## Notes', '', r.notes || '—', '');
  if (r.feedback) L.push('## AI 反馈', '', r.feedback, '');
  if (r.modelAnswer) L.push('## 修改版（基于你的作答）', '', r.modelAnswer, '');
  if (r.reference) L.push('## 范文（参考范文）', '', r.reference, '');
  if (r.vocab && r.vocab.length) {
    L.push('## 词汇笔记', '');
    r.vocab.forEach((v) => L.push(`- **${v.word}** — ${v.note || ''}`));
    L.push('');
  }
  if (r.audioFile) L.push('## Audio', '', r.audioFile, '');
  return L.join('\n') + '\n';
}

function writeRecordFile(record) {
  const id = safeId(record.id);
  if (!id) return;
  fs.writeFileSync(path.join(RECORDS_DIR, `${id}.md`), recordToMarkdown(record), 'utf8');
}

function deleteRecordFiles(record) {
  const id = safeId(record && record.id);
  if (id) {
    try { fs.unlinkSync(path.join(RECORDS_DIR, `${id}.md`)); } catch {}
  }
  if (record && record.audioFile) {
    const base = path.basename(String(record.audioFile));
    if (/^[A-Za-z0-9_.-]+$/.test(base)) {
      try { fs.unlinkSync(path.join(AUDIO_DIR, base)); } catch {}
    }
  }
}

function sanitizeRecord(input) {
  if (!input || typeof input !== 'object') return null;
  const scores = input.scores && typeof input.scores === 'object' ? input.scores : {};
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 9 ? n : null;
  };
  return {
    id: safeId(input.id),
    createdAt: typeof input.createdAt === 'string' ? input.createdAt : new Date().toISOString(),
    mode: typeof input.mode === 'string' ? input.mode.slice(0, 64) : '',
    question: typeof input.question === 'string' ? input.question.slice(0, 4000) : '',
    transcript: typeof input.transcript === 'string' ? input.transcript.slice(0, 20000) : '',
    notes: typeof input.notes === 'string' ? input.notes.slice(0, 10000) : '',
    feedback: typeof input.feedback === 'string' ? input.feedback.slice(0, 10000) : '',
    modelAnswer: typeof input.modelAnswer === 'string' ? input.modelAnswer.slice(0, 20000) : '',
    reference: typeof input.reference === 'string' ? input.reference.slice(0, 20000) : '',
    vocab: Array.isArray(input.vocab)
      ? input.vocab
        .filter((v) => v && typeof v.word === 'string' && v.word)
        .map((v) => ({ word: String(v.word).slice(0, 120), note: typeof v.note === 'string' ? v.note.slice(0, 200) : '' }))
      : [],
    scores: {
      fluency: num(scores.fluency),
      lexical: num(scores.lexical),
      grammar: num(scores.grammar),
      pronunciation: num(scores.pronunciation),
      overall: num(scores.overall),
    },
    audioFile: typeof input.audioFile === 'string' && /^audio\/[A-Za-z0-9_.-]+$/.test(input.audioFile)
      ? input.audioFile
      : null,
  };
}

// ---------- AI 评分 ----------

const SCORING_SYSTEM_PROMPT = `You are a strict IELTS Speaking Examiner.
Score the candidate's answer and produce a corrected Band 7.0 version.
The candidate is a Chinese native speaker currently around Band 6.0.
Score STRICTLY and honestly — do NOT inflate scores. Use 0.5 steps from 0 to 9.
The "modelAnswer" must keep the candidate's own ideas and structure, correct their grammar and vocabulary errors, and upgrade the answer to a solid Band 7.0 level — no higher than 7.0, so it feels like a natural corrected version of the candidate's own answer.
Also list 3-6 useful words or phrases from the model answer with a VERY short English explanation (no translation into other languages).
Respond ONLY with a JSON object in exactly this shape (no other text):
{
  "scores": {"fluency": 0, "lexical": 0, "grammar": 0, "pronunciation": 0, "overall": 0},
  "strength": "one short sentence: the biggest strength",
  "weakness": "one short sentence: the biggest weakness",
  "feedback": "2-4 sentences of concrete upgrade advice (vocabulary, grammar, fluency)",
  "modelAnswer": "the corrected Band 7.0 version",
  "changes": ["short bullet", "short bullet", "short bullet"],
  "vocab": [{"word": "useful word or phrase", "note": "very short English explanation"}]
}`;

function buildScoreUserPrompt(mode, question, transcript) {
  return [
    `Mode: ${mode || '—'}`,
    `Question: ${question || '—'}`,
    'Candidate answer:',
    transcript,
  ].join('\n');
}

// 无作答时仅生成 Band 7.5 参考范文
const MODEL_ONLY_PROMPT = `You are an IELTS Speaking coach.
Write a Band 7.5 model answer for the given IELTS Speaking question.
The candidate has NOT answered yet, so do NOT score anything — just write a natural first-person model answer with varied vocabulary, complex grammar range and cohesive devices, 100-180 words for Part 1, 180-240 words for Part 2, and 90-130 words per Part 3 question.
Also list 3-6 useful words or phrases from the model answer with a VERY short English explanation (no translation into other languages).
Respond ONLY with a JSON object in exactly this shape (no other text):
{
  "scores": {"fluency": null, "lexical": null, "grammar": null, "pronunciation": null, "overall": null},
  "strength": "",
  "weakness": "",
  "feedback": "",
  "modelAnswer": "the Band 7.5 model answer",
  "changes": [],
  "vocab": [{"word": "useful word or phrase", "note": "very short English explanation"}]
}`;

function buildModelOnlyUserPrompt(mode, question) {
  return [
    `Mode: ${mode || '—'}`,
    `Question: ${question || '—'}`,
  ].join('\n');
}

function validateScore(obj) {
  const s = obj && obj.scores && typeof obj.scores === 'object' ? obj.scores : {};
  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(9, Math.max(0, n)) : null;
  };
  return {
    scores: {
      fluency: num(s.fluency),
      lexical: num(s.lexical),
      grammar: num(s.grammar),
      pronunciation: num(s.pronunciation),
      overall: num(s.overall),
    },
    strength: typeof obj.strength === 'string' ? obj.strength : '',
    weakness: typeof obj.weakness === 'string' ? obj.weakness : '',
    feedback: typeof obj.feedback === 'string' ? obj.feedback : '',
    modelAnswer: typeof obj.modelAnswer === 'string' ? obj.modelAnswer : '',
    changes: Array.isArray(obj.changes) ? obj.changes.filter((c) => typeof c === 'string') : [],
    vocab: Array.isArray(obj.vocab)
      ? obj.vocab
        .filter((v) => v && typeof v.word === 'string' && v.word)
        .map((v) => ({ word: String(v.word).slice(0, 120), note: typeof v.note === 'string' ? v.note.slice(0, 200) : '' }))
      : [],
  };
}

function parseScore(content) {
  if (typeof content === 'string') {
    try { return validateScore(JSON.parse(content)); } catch {}
    const m = content.match(/\{[\s\S]*\}/);
    if (m) { try { return validateScore(JSON.parse(m[0])); } catch {} }
  }
  return {
    scores: { fluency: null, lexical: null, grammar: null, pronunciation: null, overall: null },
    strength: '', weakness: '',
    feedback: typeof content === 'string' ? content : '',
    modelAnswer: typeof content === 'string' ? content : '',
    changes: [],
  };
}

async function scoreAnswer({ mode, question, transcript }) {
  const baseURL = (process.env.IELTS_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
  const model = process.env.IELTS_MODEL || 'deepseek-chat';
  const key = process.env.DEEPSEEK_API_KEY;
  const modelOnly = !transcript;
  const resp = await fetch(baseURL + '/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + key,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: modelOnly ? MODEL_ONLY_PROMPT : SCORING_SYSTEM_PROMPT },
        { role: 'user', content: modelOnly ? buildModelOnlyUserPrompt(mode, question) : buildScoreUserPrompt(mode, question, transcript) },
      ],
      temperature: 0.3,
      response_format: { type: 'json_object' },
      max_tokens: 3000,
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error('DeepSeek API ' + resp.status + (text ? ': ' + text.slice(0, 200) : ''));
  }
  const data = await resp.json();
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('DeepSeek 返回为空');
  const result = parseScore(content);
  if (modelOnly) {
    // 仅生成范文：强制清空评分与反馈字段（模型可能填 0 等占位值）
    result.scores = { fluency: null, lexical: null, grammar: null, pronunciation: null, overall: null };
    result.strength = '';
    result.weakness = '';
    result.feedback = '';
    result.changes = [];
  }
  return result;
}

// ---------- HTTP 工具 ----------

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function parseJsonBody(req) {
  const buf = await readBody(req, MAX_BODY);
  if (buf.length === 0) return {};
  return JSON.parse(buf.toString('utf8'));
}

function serveStatic(res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(APP_DIR, rel);
  const root = path.resolve(APP_DIR);
  if (filePath !== root && !filePath.startsWith(root + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    res.end(data);
  });
}

function serveAudio(res, name) {
  if (!/^[A-Za-z0-9_.-]+$/.test(name)) { res.writeHead(400); res.end(); return; }
  const filePath = path.join(AUDIO_DIR, name);
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Accept-Ranges': 'bytes' });
    res.end(data);
  });
}

// ---------- 路由 ----------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;
  const method = req.method || 'GET';
  if (LOG_REQUESTS && !p.startsWith('/records/audio/')) {
    const ua = String(req.headers['user-agent'] || '').slice(0, 90);
    console.log(new Date().toISOString(), method, p, '| UA:', ua);
  }

  try {
    // API：记录列表 / 新建
    if (p === '/api/records' && method === 'GET') {
      return json(res, 200, readRecords());
    }
    if (p === '/api/records' && method === 'POST') {
      const raw = await parseJsonBody(req);
      const record = sanitizeRecord(raw);
      if (!record || !record.id) return json(res, 400, { error: '缺少有效 id' });
      const records = readRecords();
      if (records.some((r) => r.id === record.id)) return json(res, 409, { error: '记录已存在' });
      records.push(record);
      records.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      writeRecords(records);
      writeRecordFile(record);
      return json(res, 201, record);
    }

    // API：单条更新 / 删除
    const m = p.match(/^\/api\/records\/([A-Za-z0-9_-]+)$/);
    if (m) {
      const id = m[1];
      if (method === 'PUT') {
        const raw = await parseJsonBody(req);
        const record = sanitizeRecord({ ...raw, id });
        if (!record) return json(res, 400, { error: '无效数据' });
        const records = readRecords();
        const idx = records.findIndex((r) => r.id === id);
        if (idx === -1) return json(res, 404, { error: '记录不存在' });
        records[idx] = record;
        writeRecords(records);
        writeRecordFile(record);
        return json(res, 200, record);
      }
      if (method === 'DELETE') {
        const records = readRecords();
        const idx = records.findIndex((r) => r.id === id);
        if (idx === -1) return json(res, 404, { error: '记录不存在' });
        const [removed] = records.splice(idx, 1);
        writeRecords(records);
        deleteRecordFiles(removed);
        return json(res, 200, { ok: true });
      }
    }

    // API：音频上传
    if (p === '/api/audio' && method === 'POST') {
      const raw = await parseJsonBody(req);
      const id = safeId(raw.id);
      if (!id) return json(res, 400, { error: '缺少有效 id' });
      let data = raw.data;
      if (typeof data !== 'string') return json(res, 400, { error: '缺少音频数据' });
      // 兼容 data URI 前缀
      const comma = data.indexOf(',');
      if (data.startsWith('data:') && comma !== -1) data = data.slice(comma + 1);
      const buf = Buffer.from(data, 'base64');
      if (buf.length === 0) return json(res, 400, { error: '音频为空' });
      const file = `${id}.wav`;
      fs.writeFileSync(path.join(AUDIO_DIR, file), buf);
      return json(res, 201, { audioFile: `audio/${file}` });
    }

    // API：本地离线转写（SenseVoice）
    if (p === '/api/transcribe' && method === 'POST') {
      if (!sttReady()) return json(res, 503, { error: '语音模型未就绪（正在下载或缺失，请稍后再试）' });
      const raw = await parseJsonBody(req);
      const id = safeId(raw.id);
      if (!id) return json(res, 400, { error: '缺少有效 id' });
      let data = raw.data;
      if (typeof data !== 'string') return json(res, 400, { error: '缺少音频数据' });
      const comma = data.indexOf(',');
      if (data.startsWith('data:') && comma !== -1) data = data.slice(comma + 1);
      const buf = Buffer.from(data, 'base64');
      if (buf.length === 0) return json(res, 400, { error: '音频为空' });
      if (buf.length > 20 * 1024 * 1024) return json(res, 413, { error: '音频过大（超过 20MB）' });
      const file = `${id}.wav`;
      fs.writeFileSync(path.join(AUDIO_DIR, file), buf);
      try {
        const text = await transcribeWav(buf);
        return json(res, 200, { text, audioFile: `audio/${file}` });
      } catch (e) {
        if (e && e.message === 'STT_MODEL_MISSING') return json(res, 503, { error: '语音模型未就绪' });
        return json(res, 500, { error: '识别失败：' + String((e && e.message) || e) });
      }
    }

    // API：AI 自动评分 + 修改范文（作答为空时仅生成 Band 7.5 参考范文）
    if (p === '/api/score' && method === 'POST') {
      if (!process.env.DEEPSEEK_API_KEY) return json(res, 400, { error: '未配置 DEEPSEEK_API_KEY（请检查 ielts/.env）' });
      const raw = await parseJsonBody(req);
      const mode = typeof raw.mode === 'string' ? raw.mode.slice(0, 64) : '';
      const question = typeof raw.question === 'string' ? raw.question.slice(0, 2000) : '';
      let transcript = typeof raw.transcript === 'string' ? raw.transcript.trim() : '';
      transcript = transcript.slice(0, 4000);
      try {
        return json(res, 200, await scoreAnswer({ mode, question, transcript }));
      } catch (e) {
        try {
          await new Promise((r) => setTimeout(r, 800));
          return json(res, 200, await scoreAnswer({ mode, question, transcript }));
        } catch (e2) {
          return json(res, 502, { error: '评分失败：' + String((e2 && e2.message) || e2) });
        }
      }
    }

    // API：导出全部记录为 Markdown
    if (p === '/api/export' && method === 'GET') {
      const records = readRecords();
      const head = `# IELTS 口语练习记录 — 导出备份\n\n共 ${records.length} 条，导出时间 ${new Date().toISOString()}\n`;
      const body = records.map((r) => recordToMarkdown(r)).join('\n\n---\n\n');
      const out = head + '\n' + body;
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Disposition': 'attachment; filename="ielts-records-export.md"',
        'Content-Length': Buffer.byteLength(out),
      });
      return res.end(out);
    }

    // 音频回放
    if (p.startsWith('/records/audio/') && method === 'GET') {
      return serveAudio(res, p.slice('/records/audio/'.length));
    }

    // 静态文件
    if (method === 'GET') return serveStatic(res, p);

    json(res, 405, { error: 'method not allowed' });
  } catch (e) {
    json(res, e && e.message === 'body too large' ? 413 : 400, { error: String(e && e.message) });
  }
});

ensureDirs();
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    const url = `http://${HOST}:${PORT}`;
    console.log(`服务已在运行：${url}`);
    if (!NO_OPEN) {
      try { spawn('open', [url], { stdio: 'ignore' }); } catch {}
    }
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  const url = `http://${HOST}:${PORT}`;
  console.log(`IELTS 口语练习记录已启动：${url}`);
  console.log(`记录目录：${RECORDS_DIR}`);
  console.log('按 Ctrl+C 停止。');
  if (!NO_OPEN) {
    try {
      spawn('open', [url], { stdio: 'ignore' });
    } catch {
      // 忽略自动打开失败
    }
  }
});
