(function () {
  'use strict';

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const MODES = window.IELTS_MODES || [];
  const TOPIC_BANK = window.IELTS_TOPIC_BANK || {};
  const SCORE_FIELDS = window.IELTS_SCORE_FIELDS || [];

  // ---------- 状态 ----------
  let currentMode = MODES.length ? MODES[0].value : '';
  let recording = false;
  let audioCtx = null;
  let mediaStream = null;
  let scriptNode = null;
  let pcmChunks = [];
  let audioBlob = null;          // 已录好但尚未上传的 WAV
  let pendingAudioFile = null;   // 已上传成功的 audioFile（保存时复用）
  let sessionId = null;          // 本次练习的稳定 id（音频与记录共用）
  let timerId = null;
  let seconds = 0;
  let serverOnline = true;

  // 编辑状态
  let editId = null;
  let editCreatedAt = null;
  let editAudioFile = null;
  let editingOffline = false; // 正在编辑一条浏览器暂存记录（保存时走 POST 转正）

  const OFFLINE_KEY = 'ielts.offline.records';

  function getSessionId() {
    if (!sessionId) sessionId = generateId();
    return sessionId;
  }

  // ---------- 工具 ----------
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function generateId() {
    return Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  }

  function setStatus(msg, kind) {
    const s = $('#save-status');
    s.textContent = msg || '';
    s.className = 'status' + (kind ? ' ' + kind : '');
  }

  function showBanner(msg) {
    const b = $('#banner');
    if (msg) { b.textContent = msg; b.classList.remove('hidden'); }
    else b.classList.add('hidden');
  }

  function setServerOnline(v) {
    serverOnline = v;
    showBanner(v ? null : '⚠️ 本地服务未启动：已切换到浏览器暂存。启动服务（双击 start.command）后可保存为工作区文件并导出。');
  }

  async function api(path, opts) {
    let res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      // 网络层失败才是真的离线
      setServerOnline(false);
      e.offline = true;
      throw e;
    }
    setServerOnline(true);
    if (!res.ok) {
      let msg = '请求失败 (' + res.status + ')';
      try { const j = await res.json(); if (j && j.error) msg = j.error; } catch {}
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    const ct = res.headers.get('content-type') || '';
    return ct.includes('application/json') ? res.json() : res.text();
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  function readOfflineRecords() {
    try { return JSON.parse(localStorage.getItem(OFFLINE_KEY) || '[]'); } catch { return []; }
  }
  function writeOfflineRecords(list) {
    localStorage.setItem(OFFLINE_KEY, JSON.stringify(list));
  }

  // ---------- 初始化 UI ----------
  function buildModeChips() {
    const wrap = $('#mode-chips');
    wrap.innerHTML = '';
    MODES.forEach((m) => {
      const c = el('button', 'chip' + (m.value === currentMode ? ' active' : ''), m.label);
      c.type = 'button';
      c.addEventListener('click', () => {
        currentMode = m.value;
        $$('#mode-chips .chip').forEach((x) => x.classList.toggle('active', x.textContent === m.label));
        buildTopicPick();
        if (m.value === 'Part 1' || m.value === 'Part 2' || m.value === 'Part 3') {
          startSpeakPart(m.value);
        } else {
          exitSpeakFlow();
        }
      });
      wrap.appendChild(c);
    });
  }

  function buildTopicPick() {
    const sel = $('#topic-pick');
    const bank = TOPIC_BANK[currentMode] || [];
    sel.innerHTML = '<option value="">从题库选题…</option>';
    bank.forEach((t) => {
      const o = el('option', null, t.topic);
      o.value = t.sample;
      sel.appendChild(o);
    });
    sel.onchange = () => { if (sel.value) $('#question').value = sel.value; };
  }

  function buildScoreFields() {
    const wrap = $('#scores');
    wrap.innerHTML = '';
    SCORE_FIELDS.forEach((f) => {
      const lab = el('label', null);
      lab.appendChild(document.createTextNode(f.label));
      const inp = el('input', null);
      inp.type = 'number';
      inp.min = '0';
      inp.max = '9';
      inp.step = '0.5';
      inp.id = 's-' + f.key;
      inp.placeholder = '—';
      lab.appendChild(inp);
      wrap.appendChild(lab);
    });
  }

  function buildFilterMode() {
    const sel = $('#filter-mode');
    MODES.forEach((m) => sel.appendChild(el('option', null, m.value)));
  }

  // ---------- 录音（WAV）+ 本地离线转写 ----------
  function updateSttHint() {
    $('#stt-hint').textContent = '提示：停止录音后会自动在本地离线转写（约几秒），无需联网、不依赖浏览器型号。';
  }

  async function startRecording() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus('浏览器不支持录音', 'err');
      return;
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      setStatus('无法访问麦克风：请在浏览器/系统里允许麦克风权限', 'err');
      return;
    }
    mediaStream = stream;
    pcmChunks = [];
    audioBlob = null;
    pendingAudioFile = null;
    $('#audio-preview').classList.add('hidden');
    $('#btn-rerecord').classList.add('hidden');

    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
      const source = audioCtx.createMediaStreamSource(stream);
      scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = (ev) => {
        pcmChunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
      };
      source.connect(scriptNode);
      scriptNode.connect(audioCtx.destination);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      setStatus('无法启动录音管线：' + e.message, 'err');
      return;
    }

    recording = true;
    seconds = 0;
    updateTimer();
    timerId = setInterval(() => { seconds++; updateTimer(); }, 1000);
    const btn = $('#btn-record');
    btn.textContent = '⏹ 停止录音';
    btn.classList.add('recording');
    setStatus('录音中…');
  }

  function stopRecording() {
    recording = false;
    clearInterval(timerId);
    durationSec = seconds;
    try { mediaStream && mediaStream.getTracks().forEach((t) => t.stop()); } catch {}
    const ctx = audioCtx;
    setTimeout(() => { try { ctx && ctx.close(); } catch {} }, 500);
    const blob = buildWav();
    if (blob) {
      audioBlob = blob;
      const ap = $('#audio-preview');
      ap.src = URL.createObjectURL(blob);
      ap.classList.remove('hidden');
      $('#btn-rerecord').classList.remove('hidden');
      updateDurationDisplay();
      updateCardState();
      saveSpeakCard(); // 音频绑定卡片
    }
    const btn = $('#btn-record');
    btn.textContent = '🎙 开始录音';
    btn.classList.remove('recording');
    if (blob) autoTranscribe(blob);
    else setStatus('录音为空，请重试');
  }

  function buildWav() {
    let total = 0;
    pcmChunks.forEach((c) => { total += c.length; });
    if (!total) return null;
    const src = new Float32Array(total);
    let off = 0;
    pcmChunks.forEach((c) => { src.set(c, off); off += c.length; });
    const rate = audioCtx ? audioCtx.sampleRate : 16000;
    let samples = src;
    if (rate !== 16000) samples = resample(src, rate, 16000);
    const buf = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buf);
    const ws = (p, s) => { for (let i = 0; i < s.length; i++) v.setUint8(p + i, s.charCodeAt(i)); };
    ws(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); ws(8, 'WAVE');
    ws(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    ws(36, 'data'); v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const x = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7FFF, true);
    }
    return new Blob([buf], { type: 'audio/wav' });
  }

  function resample(src, fromRate, toRate) {
    const ratio = toRate / fromRate;
    const outLen = Math.max(1, Math.round(src.length * ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i / ratio;
      const i0 = Math.floor(pos);
      const i1 = Math.min(i0 + 1, src.length - 1);
      const t = pos - i0;
      out[i] = src[i0] * (1 - t) + src[i1] * t;
    }
    return out;
  }

  async function autoTranscribe(blob) {
    $('#stt-hint').textContent = '转写中…（本地模型推理，约几秒）';
    try {
      const data = await blobToDataURL(blob);
      const r = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: getSessionId(), data }),
      });
      if (!r.ok) {
        let msg = '转写失败 (' + r.status + ')';
        try { const j = await r.json(); if (j && j.error) msg = j.error; } catch {}
        throw new Error(msg);
      }
      const j = await r.json();
      pendingAudioFile = j.audioFile || null;
      audioBlob = null; // 已上传，保存时直接复用 audioFile
      if (j.text) {
        $('#transcript').value = j.text;
        updateScoreBtnState();
        $('#stt-hint').textContent = '✅ 转写完成（可手动修正）';
        setStatus('转写完成', 'ok');
        updateCardState(); // 已录音：展开作答区
        saveSpeakCard();
      } else {
        $('#stt-hint').textContent = '⚠️ 未识别到语音：请检查麦克风音量，或直接手动输入作答。';
        setStatus('未识别到语音，请手动输入作答', 'err');
        updateCardState();
      }
    } catch (e) {
      $('#stt-hint').textContent = '⚠️ 转写失败：' + ((e && e.message) || String(e)) + '（可手动输入作答）';
      setStatus('转写失败，可手动输入作答', 'err');
    }
  }

  function updateTimer() {
    const m = String(Math.floor(seconds / 60)).padStart(2, '0');
    const s = String(seconds % 60).padStart(2, '0');
    $('#record-timer').textContent = m + ':' + s;
  }

  // ---------- 读取表单 ----------
  function readScores() {
    const out = {};
    SCORE_FIELDS.forEach((f) => {
      const v = $('#s-' + f.key).value;
      out[f.key] = v === '' ? null : Number(v);
    });
    return out;
  }

  function readForm() {
    return {
      id: editId || getSessionId(),
      createdAt: editCreatedAt || new Date().toISOString(),
      mode: currentMode,
      question: $('#question').value.trim(),
      transcript: $('#transcript').value.trim(),
      notes: '',
      modelAnswer: $('#model-answer').value.trim(),
      vocab: currentVocab,
      scores: readScores(),
      audioFile: audioBlob ? null : (pendingAudioFile || editAudioFile), // 有未上传重录时先置空，上传后回填
    };
  }

  function updateScoreBtnState() {
    const btn = $('#btn-score');
    if (btn) btn.disabled = !$('#transcript').value.trim();
  }

  function resetForm() {
    editId = null;
    editCreatedAt = null;
    editAudioFile = null;
    editingOffline = false;
    audioBlob = null;
    pendingAudioFile = null;
    sessionId = null;
    pcmChunks = [];
    $('#question').value = '';
    $('#transcript').value = '';
    $('#model-answer').value = '';
    currentVocab = [];
    renderVocab();
    durationSec = 0;
    updateDurationDisplay();
    const ss = $('#score-status'); ss.textContent = ''; ss.className = 'status';
    SCORE_FIELDS.forEach((f) => { $('#s-' + f.key).value = ''; });
    const ap = $('#audio-preview');
    ap.classList.add('hidden');
    ap.removeAttribute('src');
    $('#btn-rerecord').classList.add('hidden');
    $('#btn-cancel-edit').classList.add('hidden');
    $('#btn-save').textContent = '保存记录';
    updateScoreBtnState();
    if (!recording) {
      const b = $('#btn-record'); b.textContent = '🎙 开始录音'; b.classList.remove('recording');
    }
    setStatus('');
    updateCardState();
  }

  // ---------- 保存 ----------
  async function saveRecord() {
    const record = readForm();
    if (!record.question && !record.transcript) { setStatus('请至少填写题目或作答', 'err'); return; }

    try {
      if (audioBlob) {
        const data = await blobToDataURL(audioBlob);
        const up = await api('/api/audio', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: record.id, data }),
        });
        record.audioFile = up.audioFile;
      }
      if (serverOnline) {
        const isEdit = !!editId && !editingOffline; // 离线暂存的记录转正走 POST
        const res = await api(isEdit ? '/api/records/' + record.id : '/api/records', {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record),
        });
        // 成功：清除同 id 的离线副本，重置表单（换新 id），提示开始下一题
        const offline = readOfflineRecords().filter((r) => r.id !== record.id);
        writeOfflineRecords(offline);
        resetForm();
        setStatus(isEdit ? '已更新，可开始下一题' : '已保存，可开始下一题', 'ok');
        await loadRecords();
        return res;
      }
      // serverOnline 已为 false 但没抛错（理论上到不了这里）
      throw Object.assign(new Error('服务未启动'), { offline: true });
    } catch (e) {
      if (e && e.offline) {
        // 真·离线 → 浏览器暂存
        const list = readOfflineRecords();
        const idx = list.findIndex((r) => r.id === record.id);
        record.offline = true;
        if (idx >= 0) list[idx] = record; else list.push(record);
        writeOfflineRecords(list);
        setStatus('服务未启动，已暂存到浏览器（启动服务后在历史里「编辑→保存」即可转存为文件）', 'err');
        await loadRecords();
        return record;
      }
      // API 明确报错（如 409 记录已存在）→ 如实显示，不误报离线
      setStatus('保存失败：' + ((e && e.message) || String(e)), 'err');
      return null;
    }
  }

  // ---------- 自动评分 ----------
  async function autoScore() {
    const transcript = $('#transcript').value.trim();
    const status = $('#score-status');
    if (!transcript) {
      status.textContent = '请先作答或输入转写，再评分';
      status.className = 'status err';
      return;
    }
    const btn = $('#btn-score');
    btn.disabled = true;
    btn.textContent = '评分中…';
    status.textContent = '';
    status.className = 'status';
    try {
      const r = await fetch('/api/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: currentMode, question: $('#question').value.trim(), transcript }),
      });
      if (!r.ok) {
        let msg = '评分失败 (' + r.status + ')';
        try { const j = await r.json(); if (j && j.error) msg = j.error; } catch {}
        throw new Error(msg);
      }
      const data = await r.json();
      applyScore(data);
      status.textContent = '评分完成，已回填分数/评语/范文';
      status.className = 'status ok';
      setServerOnline(true);
    } catch (e) {
      const msg = (e && e.message === 'Failed to fetch')
        ? '无法连接本地服务（请确认 start.command 已启动）'
        : ((e && e.message) || String(e));
      status.textContent = msg;
      status.className = 'status err';
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ 自动评分 + 范文';
    }
  }

  function applyScore(data) {
    const s = (data && data.scores) || {};
    SCORE_FIELDS.forEach((f) => {
      const v = s[f.key];
      if (v != null) $('#s-' + f.key).value = v;
    });
    $('#model-answer').value = (data && data.modelAnswer) || '';
    currentVocab = (data && Array.isArray(data.vocab)) ? data.vocab : [];
    renderVocab();
    updateCardState();
    saveSpeakCard();
  }

  // 词汇笔记（英文释义，无需翻译）
  function renderVocab() {
    const box = $('#vocab-notes');
    box.innerHTML = '';
    if (!currentVocab.length) {
      box.appendChild(el('p', 'hint', '评分或生成范文后，这里会出现范文中的亮点词汇（英文释义）。'));
      return;
    }
    const list = el('div', 'vocab-list');
    currentVocab.forEach((v) => {
      const chip = el('div', 'vocab-item');
      chip.appendChild(el('b', null, v.word));
      if (v.note) chip.appendChild(el('span', null, v.note));
      list.appendChild(chip);
    });
    box.appendChild(list);
  }

  // AI 示范音频：TTS 朗读修改版（6.5–7）
  function playAIDemo() {
    const text = ($('#model-answer').value || '').trim();
    const status = $('#ai-demo-status');
    if (!text) {
      status.textContent = '暂无修改版——先点「自动评分」生成';
      status.className = 'status err';
      setTimeout(() => { status.textContent = ''; }, 2500);
      return;
    }
    if (!('speechSynthesis' in window)) {
      status.textContent = '当前浏览器不支持语音合成';
      status.className = 'status err';
      return;
    }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    if (ttsVoice) u.voice = ttsVoice;
    u.rate = 0.9;
    u.onend = () => { status.textContent = ''; };
    u.onerror = () => { status.textContent = ''; };
    status.textContent = '▶ 播放 AI 示范中…';
    status.className = 'status';
    speechSynthesis.speak(u);
  }

  // ---------- 历史 ----------
  let lastRecords = []; // 最近一次加载的全部记录（口语流程「查看我的题库范文」用）

  async function loadRecords() {
    let server = [];
    if (serverOnline) {
      try { server = await api('/api/records'); } catch { server = []; }
    }
    const offline = readOfflineRecords();
    lastRecords = server.concat(offline);
    renderHistory(server, offline);
  }

  function renderHistory(server, offline) {
    const mode = $('#filter-mode').value;
    const q = ($('#search').value || '').toLowerCase();
    const all = server.concat(offline);
    const filtered = all
      .filter((r) => !mode || r.mode === mode)
      .filter((r) => !q || (r.question || '').toLowerCase().includes(q) || (r.transcript || '').toLowerCase().includes(q));
    $('#record-count').textContent = '共 ' + filtered.length + ' 条';

    const list = $('#history-list');
    list.innerHTML = '';
    if (!filtered.length) { list.appendChild(el('div', 'empty', '暂无记录。开始一次练习并保存吧。')); return; }

    filtered.forEach((r) => list.appendChild(renderCard(r)));
  }

  function renderCard(r) {
    const card = el('div', 'record-card');

    const head = el('div', 'record-head');
    head.appendChild(el('span', 'record-mode', r.mode || '未分类'));
    const d = r.createdAt ? new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }) : '';
    head.appendChild(el('span', 'record-date', d));
    if (r.offline) head.appendChild(el('span', 'badge', '离线暂存'));
    if (r.question) head.appendChild(el('div', 'record-question', r.question));

    const badges = el('div', 'record-badges');
    const s = r.scores || {};
    SCORE_FIELDS.forEach((f) => {
      const v = s[f.key];
      if (v != null) {
        const b = el('span', 'badge' + (f.key === 'overall' ? ' overall' : ''), f.label.split(' ')[0] + ' ' + v);
        badges.appendChild(b);
      }
    });
    if (badges.children.length) card.appendChild(badges);
    card.appendChild(head);

    const body = el('div', 'record-body');
    if (r.transcript) {
      body.appendChild(el('p', 'lbl', '作答转写'));
      body.appendChild(el('div', 'record-transcript', r.transcript));
    }
    if (r.notes) {
      body.appendChild(el('p', 'lbl', '评语 / 改进点'));
      body.appendChild(el('div', 'record-notes', r.notes));
    }
    if (r.modelAnswer) {
      body.appendChild(el('p', 'lbl', '修改版（基于你的作答）'));
      body.appendChild(el('div', 'record-transcript', r.modelAnswer));
    }
    if (r.vocab && r.vocab.length) {
      body.appendChild(el('p', 'lbl', '词汇笔记'));
      const vl = el('div', 'vocab-list');
      r.vocab.forEach((v) => {
        const chip = el('div', 'vocab-item');
        chip.appendChild(el('b', null, v.word));
        if (v.note) chip.appendChild(el('span', null, v.note));
        vl.appendChild(chip);
      });
      body.appendChild(vl);
    }
    if (r.audioFile) {
      body.appendChild(el('p', 'lbl', '录音'));
      const au = el('audio', null);
      au.controls = true;
      au.src = '/records/' + r.audioFile; // 服务端路由 /records/audio/<file>
      body.appendChild(au);
    }
    card.appendChild(body);

    const actions = el('div', 'record-actions');
    const editBtn = el('button', null, '编辑');
    editBtn.addEventListener('click', () => startEdit(r));
    const delBtn = el('button', null, '删除');
    delBtn.addEventListener('click', () => deleteRecord(r));
    actions.appendChild(editBtn);
    actions.appendChild(delBtn);
    card.appendChild(actions);

    return card;
  }

  function startEdit(r) {
    editId = r.id;
    editCreatedAt = r.createdAt;
    editAudioFile = r.audioFile || null;
    editingOffline = !!r.offline;
    sessionId = r.id; // 重录时覆盖同一音频文件
    audioBlob = null;
    pendingAudioFile = null;
    currentMode = r.mode || currentMode;
    buildModeChips();
    buildTopicPick();
    $('#question').value = r.question || '';
    $('#transcript').value = r.transcript || '';
    $('#model-answer').value = r.modelAnswer || '';
    currentVocab = Array.isArray(r.vocab) ? r.vocab : [];
    renderVocab();
    updateCardState(true); // 编辑旧记录：作答区可见
    const s = r.scores || {};
    SCORE_FIELDS.forEach((f) => { $('#s-' + f.key).value = s[f.key] != null ? s[f.key] : ''; });
    const ap = $('#audio-preview');
    if (r.audioFile) {
      ap.src = '/records/' + r.audioFile;
      ap.classList.remove('hidden');
    } else {
      ap.classList.add('hidden');
      ap.removeAttribute('src');
    }
    $('#btn-rerecord').classList.add('hidden');
    $('#btn-cancel-edit').classList.remove('hidden');
    $('#btn-save').textContent = '更新记录';
    updateScoreBtnState();
    switchTab('practice');
    setStatus('正在编辑记录 ' + r.id);
  }

  async function deleteRecord(r) {
    if (!confirm('确定删除这条记录吗？')) return;
    if (r.offline) {
      const list = readOfflineRecords().filter((x) => x.id !== r.id);
      writeOfflineRecords(list);
      await loadRecords();
      return;
    }
    try {
      await api('/api/records/' + r.id, { method: 'DELETE' });
      await loadRecords();
    } catch (e) {
      setStatus('删除失败：' + e.message, 'err');
    }
  }

  // ---------- 听力听写（三词库） ----------
  let listenQueue = [];
  let listenIdx = 0;
  let listenTotal = 0;
  let listenCorrect = 0;
  let listenWrong = [];
  let listenCurrent = null;
  let listenChecked = false;
  let listenGroupLabel = '';
  let listenRoundSaved = false;
  let listenSlow = false;
  let ttsVoice = null;
  let listenAdvanceTimer = null;
  let listenBankId = '';
  let listenGroupSel = {}; // 词库 -> 上次选的分组（切换不互相清空）
  let listenPickQueue = []; // 单练队列：从错题列表「▶ 单练」加入的词
  let wrongDetailOpen = new Set(); // 错题列表中展开详情的条目 key
  // 顺序模式断点：{ bankId|gid: { start, batchLen, done } }，持久化到 localStorage
  const SEQ_CP_KEY = 'ielts.wordbanks.seqcheckpoint.v1';
  let seqCheckpoints = loadObj(SEQ_CP_KEY);
  let listenBatchLabel = ''; // 顺序模式当前批次范围文案
  let listenSeqKey = null; // 本轮是否为顺序断点轮（值为 bankId|gid）
  let listenSeqBaseDone = 0; // 恢复断点时，本批此前已完成的词数
  let listenResumeHint = ''; // 恢复断点提示文字

  // 错题本 v2：按词库隔离 { bankId: [entries] }，条目标注 bank；拼对 +1，累计 5 次移除
  const BANK_WRONG_KEY = 'ielts.wordbanks.wrongbook.v2';
  const BANK_MASTERY_KEY = 'ielts.wordbanks.mastery.v2';

  function loadObj(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; }
  }
  function saveObj(key, obj) {
    try { localStorage.setItem(key, JSON.stringify(obj)); } catch {}
  }
  let wrongBooks = loadObj(BANK_WRONG_KEY);
  let mastery = loadObj(BANK_MASTERY_KEY);

  function currentBank() {
    return (window.WORD_BANKS || []).find((b) => b.id === listenBankId) || null;
  }
  function bankLabelOf(id) {
    const b = (window.WORD_BANKS || []).find((x) => x.id === id);
    return b ? b.label : (id || '');
  }
  function bankWrongList(bankId) {
    if (!wrongBooks[bankId]) wrongBooks[bankId] = [];
    return wrongBooks[bankId];
  }
  function bankMastery(bankId) {
    if (!mastery[bankId]) mastery[bankId] = {};
    return mastery[bankId];
  }
  function masteryKey(w) {
    return normalizeListen(w && w.w ? w.w : w);
  }

  // 拼错：错题本 +1；mastery 记录 wrongCount/answered/status
  function onWrongWord(word) {
    const b = currentBank(); if (!b) return;
    const mk = bankMastery(b.id);
    const key = masteryKey(word.w);
    const e = mk[key] || (mk[key] = { correctCount: 0, wrongCount: 0, status: '未考核', answered: false });
    e.wrongCount += 1;
    e.answered = true;
    e.status = e.correctCount > 0 ? '已答对' : '未考核';
    e.hist = e.hist || [];
    e.hist.push({ t: Date.now(), ok: false });
    if (e.hist.length > 10) e.hist = e.hist.slice(-10);
    saveObj(BANK_MASTERY_KEY, mastery);
    const list = bankWrongList(b.id);
    const found = list.find((x) => masteryKey(x.w) === key);
    if (found) { found.wrong = (found.wrong || 0) + 1; found.at = Date.now(); }
    else list.push({ w: word.w, m: word.m, ipa: word.ipa, g: word.g, bank: b.id, right: 0, wrong: 1, at: Date.now() });
    saveObj(BANK_WRONG_KEY, wrongBooks);
    refreshWrongBookOption();
    updateBankStats();
  }

  // 拼对：correctCount +1；若在错题本里则正确计数 +1，累计 5 次才移出
  function onCorrectWord(word) {
    const b = currentBank(); if (!b) return;
    const mk = bankMastery(b.id);
    const key = masteryKey(word.w);
    const e = mk[key] || (mk[key] = { correctCount: 0, wrongCount: 0, status: '未考核', answered: false });
    e.correctCount += 1;
    e.answered = true;
    e.status = '已答对';
    e.hist = e.hist || [];
    e.hist.push({ t: Date.now(), ok: true });
    if (e.hist.length > 10) e.hist = e.hist.slice(-10);
    saveObj(BANK_MASTERY_KEY, mastery);
    const list = bankWrongList(b.id);
    const idx = list.findIndex((x) => masteryKey(x.w) === key);
    if (idx >= 0) {
      list[idx].right = (list[idx].right || 0) + 1;
      if (list[idx].right >= 5) list.splice(idx, 1); // 1–4 次仍留在错题本
      saveObj(BANK_WRONG_KEY, wrongBooks);
      refreshWrongBookOption();
    }
    updateBankStats();
  }

  // 旧数据迁移 + 修剪：词库中已不存在的单词自动剔除，仍存在的保留计数
  function migrateAndPrune() {
    Object.keys(mastery).forEach((bid) => {
      const mk = mastery[bid];
      Object.keys(mk).forEach((k) => {
        const e = mk[k];
        if (e && e.correctCount === undefined) {
          const right = e.right || 0;
          const wrong = e.wrong || 0;
          mk[k] = { correctCount: right, wrongCount: wrong, status: right > 0 ? '已答对' : '未考核', answered: right + wrong > 0 };
        } else if (e) {
          e.hist = e.hist || [];
        }
      });
    });
    const valid = {};
    (window.WORD_BANKS || []).forEach((b) => {
      valid[b.id] = new Set((b.words || []).map((w) => masteryKey(w.w)));
    });
    let changed = false;
    // 修剪顺序模式断点：所属词库不存在则剔除
    Object.keys(seqCheckpoints).forEach((k) => {
      const bid = k.split('|')[0];
      if (!valid[bid]) { delete seqCheckpoints[k]; changed = true; }
    });
    if (changed) saveObj(SEQ_CP_KEY, seqCheckpoints);
    changed = false;
    Object.keys(wrongBooks).forEach((bid) => {
      if (!valid[bid]) { delete wrongBooks[bid]; changed = true; return; }
      const before = wrongBooks[bid].length;
      wrongBooks[bid] = wrongBooks[bid].filter((x) => valid[bid].has(masteryKey(x.w)));
      if (wrongBooks[bid].length !== before) changed = true;
    });
    Object.keys(mastery).forEach((bid) => {
      if (!valid[bid]) { delete mastery[bid]; changed = true; return; }
      Object.keys(mastery[bid]).forEach((k) => {
        if (!valid[bid].has(k)) { delete mastery[bid][k]; changed = true; }
      });
    });
    if (changed) { saveObj(BANK_WRONG_KEY, wrongBooks); saveObj(BANK_MASTERY_KEY, mastery); }
  }

  function refreshWrongBookOption() {
    const b = currentBank();
    const sel = $('#listen-group');
    const opt = sel ? sel.querySelector('option[value="wrong"]') : null;
    if (opt && b) {
      const n = bankWrongList(b.id).length;
      opt.textContent = `错题本（${n} 词）`;
      // 始终可选：错题列表视图需要从入口进入
    }
  }

  function updateBankStats() {
    const b = currentBank(); if (!b) return;
    const mk = bankMastery(b.id);
    const done = Object.keys(mk).filter((k) => mk[k] && mk[k].correctCount > 0).length;
    const wb = bankWrongList(b.id).length;
    let extra = '';
    const gid = $('#listen-group').value;
    if (gid !== 'wrong') {
      const cp = seqCheckpoints[b.id + '|' + gid];
      if (cp && cp.start !== undefined) {
        extra = cp.done >= cp.batchLen
          ? ` · 本批第 ${cp.start + 1}–${cp.start + cp.batchLen} 词已完成，下一轮进入下一批`
          : ` · 待续：本批第 ${cp.start + 1}–${cp.start + cp.batchLen} 词（已练 ${cp.done}）`;
      }
    }
    $('#listen-stats').textContent =
      `本词库进度：已答对 ${done} · 错题本 ${wb} · 未考核 ${Math.max(0, (b.unique || b.count) - done)}` + extra;
  }

  // 释义显示：标识类（空 / — / 释义待更新）不显示
  function displayMeaningOf(w) {
    if (!w) return '';
    const m = (w.m && w.m !== '—' && w.m !== '释义待更新') ? w.m : '';
    return [m, w.ipa ? '/' + w.ipa + '/' : '', w.syn ? '≈ ' + w.syn : ''].filter(Boolean).join(' · ');
  }

  function allWordsOfBank(b) {
    const seen = new Set();
    const out = [];
    (b.words || []).forEach((w) => {
      const k = masteryKey(w.w);
      if (!seen.has(k)) { seen.add(k); out.push(w); }
    });
    return out;
  }

  function initListening() {
    const bankSel = $('#listen-bank');
    (window.WORD_BANKS || []).forEach((b) => {
      const o = el('option', null, `${b.label}（${b.count} ${b.count > 500 ? '条' : '词'}）`);
      o.value = b.id;
      bankSel.appendChild(o);
    });
    if ((window.WORD_BANKS || []).length) {
      listenBankId = window.WORD_BANKS[0].id;
      migrateAndPrune();
      loadBankGroups();
    }
    // 清理旧版单库错题本（词库已重建，避免串库）
    try { localStorage.removeItem('ielts.listening.wrongbook'); } catch {}
    if ('speechSynthesis' in window) {
      const load = () => {
        const vs = speechSynthesis.getVoices() || [];
        ttsVoice = vs.find((v) => /^en[-_]/i.test(v.lang) && /Samantha|Google US English|Aria|Zira|Microsoft/i.test(v.name))
          || vs.find((v) => /^en[-_]/i.test(v.lang)) || null;
      };
      load();
      speechSynthesis.onvoiceschanged = load;
    }
  }

  function loadBankGroups() {
    const b = currentBank(); if (!b) return;
    const sel = $('#listen-group');
    sel.innerHTML = '';
    const optWrong = el('option', null, `错题本（${bankWrongList(b.id).length} 词）`);
    optWrong.value = 'wrong';
    sel.appendChild(optWrong);
    const optAll = el('option', null, `全部（${b.unique || b.count} 词，去重）`);
    optAll.value = 'all';
    sel.appendChild(optAll);
    (b.groups || []).forEach((g) => {
      const o = el('option', null, `${g.label}（${g.count} 词）`);
      o.value = g.id;
      sel.appendChild(o);
    });
    const saved = listenGroupSel[b.id];
    if (saved && sel.querySelector(`option[value="${saved}"]`)) sel.value = saved;
    refreshWrongBookOption();
    updateBankStats();
    updateWrongEntryUI();
  }

  function listenWordsForGroup(gid) {
    const b = currentBank(); if (!b) return [];
    if (gid === 'wrong') return bankWrongList(b.id).slice();
    if (gid === 'all') return allWordsOfBank(b);
    return (b.words || []).filter((w) => w.g === gid);
  }

  // ---------- 错题列表视图 ----------
  function updateWrongEntryUI() {
    const isWrong = $('#listen-group').value === 'wrong';
    $('#btn-listen-view-wrong').classList.toggle('hidden', !isWrong);
    updateWrongStartBtn();
  }

  function currentBankQueued() {
    return listenPickQueue.filter((x) => x.bank === listenBankId);
  }

  function updateWrongStartBtn() {
    const btn = $('#btn-listen-start');
    if ($('#listen-group').value === 'wrong') {
      const n = currentBankQueued().length;
      btn.textContent = n ? `🎧 开始错题听写 (${n})` : '🎧 开始错题听写';
    } else {
      btn.textContent = '▶ 开始听写';
    }
  }

  function openWrongView() {
    $('#listen-wrong-view').classList.remove('hidden');
    $('#listen-setup-field').classList.add('hidden');
    $('#listen-play').classList.add('hidden');
    $('#listen-done').classList.add('hidden');
    buildWrongBankFilter();
    renderWrongList();
  }

  function closeWrongView() {
    $('#listen-wrong-view').classList.add('hidden');
    $('#listen-setup-field').classList.remove('hidden');
    if (listenTotal && $('#listen-done').classList.contains('hidden')) {
      $('#listen-play').classList.remove('hidden');
    }
  }

  function allWrongCount() {
    return Object.keys(wrongBooks).reduce((s, k) => s + wrongBooks[k].length, 0);
  }

  function buildWrongBankFilter() {
    const sel = $('#wrong-filter-bank');
    const cur = sel.value || listenBankId;
    sel.innerHTML = '';
    const optAll = el('option', null, `全部词库（${allWrongCount()} 词）`);
    optAll.value = 'all';
    sel.appendChild(optAll);
    (window.WORD_BANKS || []).forEach((b) => {
      const o = el('option', null, `${b.label}（${bankWrongList(b.id).length}）`);
      o.value = b.id;
      sel.appendChild(o);
    });
    if (sel.querySelector(`option[value="${cur}"]`)) sel.value = cur;
    else sel.value = listenBankId;
  }

  function wrongBankWord(bankId, w) {
    const b = (window.WORD_BANKS || []).find((x) => x.id === bankId);
    if (!b) return null;
    const key = masteryKey(w);
    return (b.words || []).find((x) => masteryKey(x.w) === key) || null;
  }

  function masteryWordWrong(bankId, w) {
    const mk = bankMastery(bankId);
    const e = mk[masteryKey(w)];
    return e ? (e.wrongCount || 0) : 0;
  }

  function renderWrongList() {
    const bankFilter = $('#wrong-filter-bank').value;
    const sort = $('#wrong-sort').value;
    const q = ($('#wrong-search').value || '').toLowerCase();
    let rows = [];
    (window.WORD_BANKS || []).forEach((b) => {
      if (bankFilter !== 'all' && b.id !== bankFilter) return;
      bankWrongList(b.id).forEach((e) => rows.push({ e, bank: b }));
    });
    if (sort === 'wrong') rows.sort((a, b) => (b.e.wrong || 0) - (a.e.wrong || 0) || (b.e.at || 0) - (a.e.at || 0));
    else if (sort === 'recent') rows.sort((a, b) => (b.e.at || 0) - (a.e.at || 0));
    else rows.sort((a, b) => String(a.e.w).toLowerCase().localeCompare(String(b.e.w).toLowerCase()));
    if (q) rows = rows.filter((r) => String(r.e.w).toLowerCase().includes(q) || String(r.e.m || '').toLowerCase().includes(q));

    const body = $('#wrong-rows');
    body.innerHTML = '';
    const empty = $('#wrong-empty');
    if (!rows.length) {
      empty.textContent = q ? '没有匹配的错题' : '当前词库没有错题 🎉';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    rows.forEach((r) => {
      const key = r.bank.id + '|' + masteryKey(r.e.w);
      const row = el('div', 'wrong-tr wrong-row');
      const wcell = el('span', 'wrong-w', r.e.w);
      wcell.title = '点击展开详情';
      wcell.addEventListener('click', () => toggleWrongDetail(key));
      row.appendChild(wcell);
      row.appendChild(el('span', 'wrong-m', displayMeaningOf(r.e) || '—'));
      row.appendChild(el('span', 'wrong-prog', `${r.e.right || 0} / 5`));
      row.appendChild(el('span', 'wrong-cnt', String(masteryWordWrong(r.bank.id, r.e.w))));
      row.appendChild(el('span', 'wrong-bank', bankLabelOf(r.bank.id)));
      const act = el('span', 'wrong-act');
      const btn = el('button', 'ghost', '▶ 单练');
      btn.addEventListener('click', (ev) => { ev.stopPropagation(); pickForPractice(r, btn); });
      act.appendChild(btn);
      row.appendChild(act);
      body.appendChild(row);
      if (wrongDetailOpen.has(key)) body.appendChild(renderWrongDetail(r));
    });
  }

  function toggleWrongDetail(key) {
    if (wrongDetailOpen.has(key)) wrongDetailOpen.delete(key);
    else wrongDetailOpen.add(key);
    renderWrongList();
  }

  function renderWrongDetail(r) {
    const src = wrongBankWord(r.bank.id, r.e.w);
    const me = bankMastery(r.bank.id)[masteryKey(r.e.w)] || {};
    const hist = (me.hist || []).slice(-5).reverse()
      .map((h) => (h.ok ? '✅ 答对' : '❌ 答错') + ' ' + new Date(h.t).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }))
      .join('　');
    const st = (src && src.st) ? src.st : '';
    const note = (st && (st.includes('易错') || st.includes('误记'))) ? st
      : (st && st !== '未考核' && st !== '已答对' ? st : '');
    const d = el('div', 'wrong-detail');
    d.textContent =
      `出现篇章：${(src && src.p) || '—'}　｜　篇数：${src ? src.n : '—'}\n` +
      `误记备注：${note || '—'}\n` +
      `最近记录：${hist || '（暂无）'}`;
    return d;
  }

  function pickForPractice(r, btn) {
    const key = masteryKey(r.e.w);
    if (!listenPickQueue.find((x) => masteryKey(x.w) === key && x.bank === r.bank.id)) {
      listenPickQueue.push({ w: r.e.w, m: r.e.m, ipa: r.e.ipa, g: r.e.g, bank: r.bank.id });
    }
    updateWrongStartBtn();
    if (btn) {
      btn.textContent = '✓ 已加入';
      setTimeout(() => { btn.textContent = '▶ 单练'; }, 900);
    }
  }

  function shuffleArr(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  function startListenRound(pool, customLabel) {
    clearTimeout(listenAdvanceTimer);
    const gid = $('#listen-group').value;
    const n = Number($('#listen-count').value);
    const order = $('#listen-order').value;
    const opt = $('#listen-group').selectedOptions[0];
    listenGroupLabel = customLabel || (opt ? opt.textContent : '听力听写');
    const source = pool || listenWordsForGroup(gid);
    if (!source.length) { alert('词库为空'); return; }
    let arr = source.slice();
    listenBatchLabel = '';
    listenSeqKey = null;
    listenSeqBaseDone = 0;
    listenResumeHint = '';
    if (!pool && order === 'seq' && gid !== 'wrong') {
      // 顺序模式：断点持久化，整批练完才进入下一批
      const key = listenBankId + '|' + gid;
      const len = arr.length;
      let cp = seqCheckpoints[key];
      let resume = false;
      if (cp && cp.start !== undefined) {
        if (cp.done >= cp.batchLen) {
          // 整批已完成 → 下一批
          cp.start = (cp.start + cp.batchLen) % len;
          cp.batchLen = Math.min(n, len - cp.start);
          cp.done = 0;
        } else {
          // 未完成 → 从断点继续
          resume = true;
          listenSeqBaseDone = cp.done;
        }
      } else {
        cp = { start: 0, batchLen: Math.min(n, len), done: 0 };
      }
      const batch = arr.slice(cp.start, cp.start + cp.batchLen);
      arr = resume ? batch.slice(cp.done) : batch;
      listenSeqKey = key;
      listenBatchLabel = `本批第 ${cp.start + 1}–${cp.start + cp.batchLen} 词` + (resume ? '（续练）' : '');
      listenResumeHint = resume
        ? `已恢复断点：本批第 ${cp.start + 1}–${cp.start + cp.batchLen} 词，从第 ${cp.start + cp.done + 1} 词继续（已完成 ${cp.done}/${cp.batchLen}）`
        : '';
      seqCheckpoints[key] = cp;
      saveObj(SEQ_CP_KEY, seqCheckpoints);
      updateBankStats();
    } else if (order === 'random') {
      arr = shuffleArr(arr);
    }
    // pool 模式（错题/单练/复习）、随机模式保持原逻辑
    listenQueue = arr.slice(0, Math.min(n, arr.length));
    listenTotal = listenQueue.length;
    listenIdx = 0;
    listenCorrect = 0;
    listenWrong = [];
    listenRoundSaved = false;
    setListenStatus('');
    $('#listen-done').classList.add('hidden');
    $('#listen-play').classList.remove('hidden');
    nextListenWord();
  }

  function nextListenWord() {
    clearTimeout(listenAdvanceTimer);
    listenCurrent = listenQueue.shift();
    listenChecked = false;
    const inp = $('#listen-input');
    inp.value = '';
    inp.disabled = false;
    inp.classList.remove('wrong', 'right');
    // 自动聚焦：换词后光标直接落在输入框内，无需鼠标点击即可继续键入
    inp.focus();
    if (document.activeElement !== inp) {
      setTimeout(() => { try { inp.focus(); } catch {} }, 50); // 兼容少数浏览器的失焦时序
    }
    $('#btn-listen-check').classList.remove('hidden');
    $('#btn-listen-next').classList.add('hidden');
    const fb = $('#listen-feedback'); fb.textContent = ''; fb.className = 'listen-feedback';
    $('#listen-hint-text').classList.add('hidden');
    listenIdx++;
    if (listenIdx === 1 && listenResumeHint) {
      fb.textContent = '↩️ ' + listenResumeHint; // 恢复断点提示
      listenResumeHint = '';
    }
    $('#listen-progress-text').textContent = `第 ${listenIdx} / ${listenTotal} 词` + (listenBatchLabel ? ` · ${listenBatchLabel}` : '');
    $('#listen-accuracy').textContent = `正确 ${listenCorrect} · ${listenIdx > 1 ? Math.round(listenCorrect / (listenIdx - 1) * 100) : 0}%`;
    if (listenCurrent) speakListenWord(listenCurrent.w);
  }

  function speakListenWord(text) {
    if (!('speechSynthesis' in window)) {
      const fb = $('#listen-feedback'); fb.textContent = '当前浏览器不支持语音合成，无法发音'; fb.className = 'listen-feedback bad';
      return;
    }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    if (ttsVoice) u.voice = ttsVoice;
    u.rate = listenSlow ? 0.5 : 0.85;
    u.pitch = 1;
    const btn = $('#btn-listen-play');
    btn.classList.add('playing');
    u.onend = () => btn.classList.remove('playing');
    u.onerror = () => btn.classList.remove('playing');
    speechSynthesis.speak(u);
  }

  function normalizeListen(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function checkListenWord() {
    if (!listenCurrent || listenChecked) return;
    const typed = normalizeListen($('#listen-input').value);
    if (!typed) return;
    listenChecked = true;
    const inp = $('#listen-input');
    inp.disabled = true;
    const fb = $('#listen-feedback');
    const ok = typed === normalizeListen(listenCurrent.w);
    const meaning = displayMeaningOf(listenCurrent);
    if (ok) {
      listenCorrect++;
      inp.classList.add('right');
      fb.textContent = `✅ 正确！${listenCurrent.w}${meaning ? ' —— ' + meaning : ''}`;
      fb.className = 'listen-feedback ok';
      onCorrectWord(listenCurrent); // 已答对 +1；错题本对计数 +1（满 5 次移出）
    } else {
      inp.classList.add('wrong');
      fb.textContent = `❌ 你写的是「${$('#listen-input').value.trim()}」，正确拼写：${listenCurrent.w}${meaning ? ' —— ' + meaning : ''}`;
      fb.className = 'listen-feedback bad';
      listenWrong.push(listenCurrent);
      onWrongWord(listenCurrent); // 自动归集到错题本
    }
    $('#listen-accuracy').textContent = `正确 ${listenCorrect} · ${Math.round(listenCorrect / listenIdx * 100)}%`;
    // 顺序模式：每答完一个词，持久化批次内完成位置（断点）
    if (listenSeqKey) {
      const cp = seqCheckpoints[listenSeqKey];
      if (cp) {
        cp.done = listenSeqBaseDone + listenIdx;
        seqCheckpoints[listenSeqKey] = cp;
        saveObj(SEQ_CP_KEY, seqCheckpoints);
        updateBankStats();
      }
    }
    $('#btn-listen-check').classList.add('hidden');
    if (listenQueue.length) {
      $('#btn-listen-next').classList.remove('hidden');
      // 回车校验后自动跳下一词：答对快速衔接，答错多留时间看正确拼写
      listenAdvanceTimer = setTimeout(() => nextListenWord(), ok ? 900 : 2000);
    } else {
      finishListenRound();
    }
  }

  function finishListenRound() {
    $('#listen-play').classList.add('hidden');
    $('#listen-done').classList.remove('hidden');
    const acc = listenTotal ? Math.round(listenCorrect / listenTotal * 100) : 0;
    $('#listen-summary').textContent = `共 ${listenTotal} 词，正确 ${listenCorrect} 词，正确率 ${acc}%。`;
    const wl = $('#listen-wrong-list');
    wl.innerHTML = '';
    if (listenWrong.length) {
      wl.appendChild(el('p', 'lbl', `错词（${listenWrong.length} 个）`));
      listenWrong.forEach((w) => {
        const item = el('div', 'listen-wrong-item');
        item.appendChild(el('b', null, w.w));
        const dm = displayMeaningOf(w);
        if (dm) item.appendChild(el('span', 'listen-mean', dm));
        // 错题本进度（拼对 x/5）与所属词库标注
        const b = currentBank();
        if (b) {
          const entry = bankWrongList(b.id).find((x) => masteryKey(x.w) === masteryKey(w.w));
          if (entry) item.appendChild(el('span', 'listen-mean', `已拼对 ${entry.right}/5`));
          item.appendChild(el('span', 'badge', bankLabelOf(b.id)));
        }
        wl.appendChild(item);
      });
      $('#btn-listen-review').classList.remove('hidden');
    } else {
      wl.appendChild(el('p', 'lbl', '全部正确，太棒了！'));
      $('#btn-listen-review').classList.add('hidden');
    }
  }

  function setListenStatus(msg, kind) {
    const s = $('#listen-save-status');
    s.textContent = msg || '';
    s.className = 'status' + (kind ? ' ' + kind : '');
  }

  async function saveListenRecord() {
    if (!listenTotal) return;
    if (listenRoundSaved) { setListenStatus('本轮已保存过', 'ok'); return; }
    const acc = Math.round(listenCorrect / listenTotal * 100);
    const record = {
      id: generateId(),
      createdAt: new Date().toISOString(),
      mode: 'Listening',
      question: `听力听写：${bankLabelOf(listenBankId)} · ${listenGroupLabel} · ${listenTotal} 词`,
      transcript: `正确 ${listenCorrect}/${listenTotal}（${acc}%）\n错词：\n`
        + (listenWrong.length ? listenWrong.map((w) => `${w.w}  ${displayMeaningOf(w) || ''}`.trim()).join('\n') : '（无）'),
      notes: '',
      scores: { fluency: null, lexical: null, grammar: null, pronunciation: null, overall: null },
      audioFile: null,
    };
    try {
      await api('/api/records', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record),
      });
      listenRoundSaved = true;
      setListenStatus('已保存到历史记录', 'ok');
      await loadRecords();
    } catch (e) {
      setListenStatus('保存失败：' + ((e && e.message) || String(e)), 'err');
    }
  }

  // ---------- 口语题库出题流程（2026.9-12 官方题库，禁止编造题目） ----------
  let speakPart = null;      // 'Part 1' | 'Part 2' | 'Part 3' | null
  let speakIdx = 0;          // 当前作用域内的题目下标
  let speakPart2Idx = 0;     // 当前 Part 2 题卡下标（Part 3 话题对齐）
  let speakScope = null;     // null = 全部话题顺序遍历；否则 = 选中话题下标
  let speakTopicSeq = [];    // 话题模式下的题目序列（仅当前话题内轮询）
  let currentVocab = [];     // 当前题目的词汇笔记 [{word, note}]
  let durationSec = 0;       // 当前录音时长（秒）

  // 卡片会话缓存：音频绑定题目（内存 + localStorage 镜像）
  const SPEAK_CARDS_KEY = 'ielts.speakcards.v1';
  let speakCards = loadObj(SPEAK_CARDS_KEY) || {};

  function speakCardKey() {
    const q = $('#question').value.trim();
    return (speakPart || currentMode) + '|' + q;
  }

  function saveSpeakCard() {
    if (!speakPart) return;
    const q = $('#question').value.trim();
    if (!q) return;
    const key = speakCardKey();
    const card = speakCards[key] || {};
    card.audioFile = pendingAudioFile || editAudioFile || card.audioFile || null;
    if (audioBlob) {
      if (card.blobUrl) { try { URL.revokeObjectURL(card.blobUrl); } catch {} }
      card.blobUrl = URL.createObjectURL(audioBlob);
    }
    card.durationSec = durationSec || card.durationSec || 0;
    card.transcript = $('#transcript').value;
    card.modelAnswer = $('#model-answer').value;
    card.vocab = currentVocab;
    card.scores = {};
    SCORE_FIELDS.forEach((f) => { card.scores[f.key] = $('#s-' + f.key).value === '' ? null : Number($('#s-' + f.key).value); });
    speakCards[key] = card;
    // localStorage 镜像（只存可序列化字段）
    const mirror = {};
    Object.keys(speakCards).forEach((k) => {
      const c = speakCards[k];
      mirror[k] = { audioFile: c.audioFile || null, durationSec: c.durationSec || 0, transcript: c.transcript || '', modelAnswer: c.modelAnswer || '', vocab: c.vocab || [], scores: c.scores || {} };
    });
    saveObj(SPEAK_CARDS_KEY, mirror);
  }

  function restoreSpeakCard() {
    if (!speakPart) return false;
    const key = speakCardKey();
    const card = speakCards[key];
    if (!card) return false;
    if (card.audioFile) {
      pendingAudioFile = card.audioFile;
      const ap = $('#audio-preview');
      ap.src = '/records/' + card.audioFile;
      ap.classList.remove('hidden');
      $('#btn-rerecord').classList.remove('hidden');
    } else if (card.blobUrl) {
      const ap = $('#audio-preview');
      ap.src = card.blobUrl;
      ap.classList.remove('hidden');
      $('#btn-rerecord').classList.remove('hidden');
    }
    durationSec = card.durationSec || 0;
    updateDurationDisplay();
    $('#transcript').value = card.transcript || '';
    $('#model-answer').value = card.modelAnswer || '';
    currentVocab = Array.isArray(card.vocab) ? card.vocab : [];
    renderVocab();
    const s = card.scores || {};
    SCORE_FIELDS.forEach((f) => { $('#s-' + f.key).value = s[f.key] != null ? s[f.key] : ''; });
    updateScoreBtnState();
    updateCardState();
    return true;
  }

  function deleteSpeakCard() {
    const key = speakCardKey();
    if (speakCards[key]) {
      try { if (speakCards[key].blobUrl) URL.revokeObjectURL(speakCards[key].blobUrl); } catch {}
      delete speakCards[key];
      const mirror = {};
      Object.keys(speakCards).forEach((k) => {
        const c = speakCards[k];
        mirror[k] = { audioFile: c.audioFile || null, durationSec: c.durationSec || 0, transcript: c.transcript || '', modelAnswer: c.modelAnswer || '', vocab: c.vocab || [], scores: c.scores || {} };
      });
      saveObj(SPEAK_CARDS_KEY, mirror);
    }
  }

  function updateDurationDisplay() {
    const d = $('#record-duration');
    if (durationSec > 0) {
      const m = String(Math.floor(durationSec / 60)).padStart(2, '0');
      const s = String(durationSec % 60).padStart(2, '0');
      d.textContent = '⏱ 时长 ' + m + ':' + s;
      d.classList.remove('hidden');
    } else {
      d.classList.add('hidden');
    }
  }

  function speakBank() {
    return window.SPEAKING_BANK || { part1: [], part2: [] };
  }

  // 当前 Part 的话题清单（文档顺序）：{label, section, count}
  function speakTopics() {
    const b = speakBank();
    if (speakPart === 'Part 1') {
      const order = [];
      const map = new Map();
      b.part1.forEach((it) => {
        if (!map.has(it.topic)) {
          map.set(it.topic, { label: it.topic, section: it.section, count: 0 });
          order.push(map.get(it.topic));
        }
        map.get(it.topic).count++;
      });
      return order;
    }
    if (speakPart === 'Part 2') {
      return b.part2.map((it) => ({ label: it.topic, section: it.section, count: 1 }));
    }
    if (speakPart === 'Part 3') {
      return b.part2.map((it) => ({ label: it.topic, count: it.part3.length }));
    }
    return [];
  }

  // 指定话题的题目序列
  function speakTopicSequence(topicIdx) {
    const b = speakBank();
    const topics = speakTopics();
    const label = topics[topicIdx] ? topics[topicIdx].label : '';
    if (speakPart === 'Part 1') return b.part1.filter((it) => it.topic === label);
    if (speakPart === 'Part 2') {
      const card = b.part2[topicIdx];
      return card ? [card] : [];
    }
    if (speakPart === 'Part 3') {
      const card = b.part2[topicIdx];
      return card ? card.part3.map((q) => q) : [];
    }
    return [];
  }

  function speakTotals() {
    if (speakScope != null) return speakTopicSeq.length;
    const b = speakBank();
    if (speakPart === 'Part 1') return b.part1.length;
    if (speakPart === 'Part 2') return b.part2.length;
    if (speakPart === 'Part 3') {
      const card = b.part2[speakPart2Idx];
      return card ? card.part3.length : 0;
    }
    return 0;
  }

  // 刷新当前 Part 的话题下拉（与听写词表选择逻辑一致）
  function buildSpeakTopicPick() {
    const sel = $('#speak-topic-pick');
    sel.innerHTML = '';
    const optAll = el('option', null, '全部话题（按顺序遍历）');
    optAll.value = 'all';
    sel.appendChild(optAll);
    speakTopics().forEach((t, i) => {
      const unit = speakPart === 'Part 2' ? '卡' : '题';
      const o = el('option', null, `${i + 1}. ${t.label}（${t.count} ${unit}）`);
      o.value = String(i);
      sel.appendChild(o);
    });
    sel.value = speakScope == null ? 'all' : String(speakScope);
  }

  function startSpeakPart(part) {
    const b = speakBank();
    if (part !== 'Part 1' && part !== 'Part 2' && part !== 'Part 3') return;
    if ((part === 'Part 1' && !b.part1.length) || (part === 'Part 2' && !b.part2.length)) {
      alert('题库为空');
      return;
    }
    if (part === 'Part 3' && !b.part2.length) {
      alert('Part 2 题库为空，无法对齐话题');
      return;
    }
    speakPart = part;
    speakIdx = 0;    // 切换 Part：重置该 Part 的进度，从第一道题开始
    speakScope = null; // 默认不选话题：按顺序遍历全部话题
    speakTopicSeq = [];
    enterSpeakFlow();
    buildSpeakTopicPick();
    loadSpeakQuestion();
  }

  // 用户自主点击话题 → 直接进入该话题刷题
  function startSpeakTopic(topicIdx) {
    const seq = speakTopicSequence(topicIdx);
    if (!seq.length) return;
    speakScope = topicIdx;
    speakTopicSeq = seq;
    speakIdx = 0;
    enterSpeakFlow();
    buildSpeakTopicPick();
    loadSpeakQuestion();
  }

  function enterSpeakFlow() {
    $('#speak-flow').classList.remove('hidden');
    $('#speak-actions').classList.remove('hidden');
    $('#speak-mine-panel').classList.add('hidden');
    $('#question-field').classList.add('hidden'); // 口语卡片：只保留顶部题目，隐藏下方重复题目区
    $('#topic-pick').classList.add('hidden');
    $('#question').readOnly = true;
  }

  function exitSpeakFlow() {
    speakPart = null;
    $('#speak-flow').classList.add('hidden');
    $('#speak-actions').classList.add('hidden');
    $('#speak-mine-panel').classList.add('hidden');
    $('#question-field').classList.remove('hidden');
    $('#topic-pick').classList.remove('hidden');
    $('#question').readOnly = false;
    updateCardState(true); // 自由模式：作答区始终可见
    resetForm();
  }

  // 卡片状态：未录音（仅题目+录音按钮）/ 已录音（全部区块）
  function cardHasContent() {
    if (audioBlob || pendingAudioFile) return true;
    if ($('#transcript').value.trim()) return true;
    if ($('#model-answer').value.trim()) return true;
    if (currentVocab.length) return true;
    let scored = false;
    SCORE_FIELDS.forEach((f) => { if ($('#s-' + f.key).value !== '') scored = true; });
    return scored;
  }

  function updateCardState(forceShow) {
    if (speakPart) {
      $('#speak-answer-sections').classList.toggle('hidden', !cardHasContent());
    } else if (forceShow !== undefined) {
      $('#speak-answer-sections').classList.toggle('hidden', !forceShow);
    }
  }

  function clearAnswerOnly() {
    $('#transcript').value = '';
    $('#model-answer').value = '';
    currentVocab = [];
    renderVocab();
    SCORE_FIELDS.forEach((f) => { $('#s-' + f.key).value = ''; });
    audioBlob = null;
    pendingAudioFile = null;
    pcmChunks = [];
    durationSec = 0;
    updateDurationDisplay();
    const ap = $('#audio-preview');
    ap.classList.add('hidden');
    ap.removeAttribute('src');
    $('#btn-rerecord').classList.add('hidden');
    editId = null;
    editCreatedAt = null;
    editAudioFile = null;
    editingOffline = false;
    sessionId = null;
    const ss = $('#score-status'); ss.textContent = ''; ss.className = 'status';
    setStatus('');
    updateScoreBtnState();
    updateCardState();
  }

  function loadSpeakQuestion() {
    const b = speakBank();
    // 换题前：保存当前卡片状态（音频绑定卡片，回看可回放）
    if (speakPart && $('#question').value.trim()) saveSpeakCard();
    const total = speakTotals();
    const scoped = speakScope != null;
    const scopeLabel = scoped ? (speakTopics()[speakScope] || {}).label : '';
    if (speakPart === 'Part 1') {
      const it = scoped ? speakTopicSeq[speakIdx] : b.part1[speakIdx];
      if (!it) { showSpeakDone(); return; }
      $('#question').value = it.q;
      const cue = $('#speak-cue');
      cue.innerHTML = '';
      cue.appendChild(el('div', 'speak-desc', it.q));
      $('#speak-progress').textContent = scoped
        ? `Part 1 · 话题「${scopeLabel}」· 第 ${speakIdx + 1} / ${total} 题`
        : `Part 1 · 第 ${speakIdx + 1} / ${total} 题`;
      $('#speak-topic').textContent = `主题：${it.topic} · ${it.section}`;
    } else if (speakPart === 'Part 2') {
      const cardIdx = scoped ? speakScope : speakIdx;
      const it = b.part2[cardIdx];
      if (!it) { showSpeakDone(); return; }
      speakPart2Idx = cardIdx;
      $('#question').value = [it.cue, 'You should say:', ...it.points].join('\n');
      renderCueCard(it);
      $('#speak-progress').textContent = scoped
        ? `Part 2 · 话题「${scopeLabel}」`
        : `Part 2 · 第 ${speakIdx + 1} / ${total} 题卡`;
      $('#speak-topic').textContent = `主题：${it.topic} · ${it.section}`;
    } else if (speakPart === 'Part 3') {
      const cardIdx = scoped ? speakScope : speakPart2Idx;
      const card = b.part2[cardIdx] || b.part2[0];
      const q = scoped ? speakTopicSeq[speakIdx] : (card ? card.part3[speakIdx] : undefined);
      if (!q) { showSpeakDone(); return; }
      $('#question').value = q;
      const cue = $('#speak-cue');
      cue.innerHTML = '';
      cue.appendChild(el('div', 'speak-desc', q));
      $('#speak-progress').textContent = scoped
        ? `Part 3 · 话题「${scopeLabel}」· 第 ${speakIdx + 1} / ${total} 题`
        : `Part 3 · 第 ${speakIdx + 1} / ${total} 题`;
      $('#speak-topic').textContent = `话题：${card ? card.topic : '—'}（对齐当前 Part 2）`;
    }
    $('#btn-speak-next').disabled = false;
    updateSpeakSwitchUI();
    updateSpeakPrevBtn();
    // 卡片恢复：命中缓存 → 完整回填（含播放条）；未命中 → 清空（unrecorded）
    if (!restoreSpeakCard()) clearAnswerOnly();
    refreshSpeakHistory(); // 回看：本题若有历史记录（录音+作答）自动展示
  }

  // 雅思真实题卡格式：原样打印题干 + You should say: + 全部要点
  function renderCueCard(it) {
    const cue = $('#speak-cue');
    cue.innerHTML = '';
    cue.appendChild(el('p', 'speak-desc', it.cue));
    cue.appendChild(el('p', 'speak-ys', 'You should say:'));
    const ul = el('ul');
    it.points.forEach((p) => {
      ul.appendChild(el('li', null, p.replace(/^- /, '')));
    });
    cue.appendChild(ul);
  }

  function showSpeakDone(msg) {
    const cue = $('#speak-cue');
    cue.innerHTML = '';
    cue.appendChild(el('div', 'speak-done', msg || '✅ 本部分题库已全部完成，你可以切换其他 Part。'));
    $('#btn-speak-next').disabled = true;
    $('#speak-progress').textContent = `${speakPart} · 已完成全部题目`;
  }

  function nextSpeak() {
    if (!speakPart) return;
    if (speakIdx + 1 >= speakTotals()) {
      if (speakScope != null) {
        // 话题模式：仅在当前话题内轮询
        if (speakTopicSeq.length <= 1) {
          showSpeakDone('✅ 本话题已全部完成，你可以选择其他话题或切换 Part。');
          return;
        }
        speakIdx = 0;
        setStatus('已到本话题末尾，从头开始轮询', 'ok');
        loadSpeakQuestion();
        return;
      }
      showSpeakDone();
      return;
    }
    speakIdx++;
    loadSpeakQuestion();
  }

  function prevSpeak() {
    if (!speakPart) return;
    if (speakIdx <= 0) {
      if (speakScope != null && speakTopicSeq.length > 1) {
        // 话题模式：回绕到本话题最后一题
        speakIdx = speakTopicSeq.length - 1;
      } else {
        return; // 全局模式第一题：不可回退
      }
    } else {
      speakIdx--;
    }
    loadSpeakQuestion();
  }

  function updateSpeakPrevBtn() {
    const btn = $('#btn-speak-prev');
    const disabled = speakIdx <= 0 && (speakScope == null || speakTopicSeq.length <= 1);
    btn.disabled = disabled;
  }

  function updateSpeakSwitchUI() {
    document.querySelectorAll('#speak-actions [data-speak-part]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.speakPart === speakPart);
    });
  }

  // 本题历史回看：共用渲染（录音回放 + 我的作答 + 修改版 + 词汇笔记）
  function renderSpeakHistory(matches) {
    const panel = $('#speak-mine-panel');
    panel.innerHTML = '';
    if (!matches.length) {
      panel.classList.add('hidden');
      return;
    }
    panel.appendChild(el('p', 'lbl', `🎧 本题共 ${matches.length} 条历史记录（可重听录音、查看既往回答）`));
    matches.forEach((r) => {
      const item = el('div', 'speak-mine-item');
      item.appendChild(el('p', 'lbl',
        '📅 ' + (r.createdAt ? new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false }) : '')
        + ' · ' + (r.mode || '') + (r.offline ? ' · 离线暂存' : '')));
      if (r.audioFile) {
        item.appendChild(el('p', 'lbl', '🎙 我的录音'));
        const au = el('audio', null);
        au.controls = true;
        au.src = '/records/' + r.audioFile;
        item.appendChild(au);
      } else if (r.offline) {
        item.appendChild(el('p', 'lbl', '🎙 无录音（离线暂存）'));
      }
      if (r.transcript) {
        item.appendChild(el('p', 'lbl', '我的作答'));
        item.appendChild(el('div', 'record-transcript', String(r.transcript).slice(0, 2000)));
      }
      if (r.modelAnswer) {
        item.appendChild(el('p', 'lbl', '修改版（基于你的作答）'));
        item.appendChild(el('div', 'record-transcript', String(r.modelAnswer).slice(0, 2000)));
      }
      if (r.vocab && r.vocab.length) {
        item.appendChild(el('p', 'lbl', '词汇笔记'));
        const vl = el('div', 'vocab-list');
        r.vocab.forEach((v) => {
          const chip = el('div', 'vocab-item');
          chip.appendChild(el('b', null, v.word));
          if (v.note) chip.appendChild(el('span', null, v.note));
          vl.appendChild(chip);
        });
        item.appendChild(vl);
      }
      panel.appendChild(item);
    });
    panel.classList.remove('hidden');
  }

  // 换题时自动回看：本题有历史记录则展示（含录音回放）
  async function refreshSpeakHistory() {
    if (!speakPart) return;
    await loadRecords();
    const q = $('#question').value.trim();
    if (!q) {
      $('#speak-mine-panel').classList.add('hidden');
      return;
    }
    const matches = lastRecords.filter((r) => (r.question || '').trim() === q).reverse();
    renderSpeakHistory(matches);
  }

  // 查看我的题库范文：手动开关（与自动回看共用渲染）
  async function viewMyModels() {
    const panel = $('#speak-mine-panel');
    if (!panel.classList.contains('hidden')) {
      panel.classList.add('hidden');
      return;
    }
    await loadRecords();
    const q = $('#question').value.trim();
    if (!q) {
      panel.innerHTML = '';
      panel.appendChild(el('p', 'lbl', '当前没有题目'));
      panel.classList.remove('hidden');
      return;
    }
    const matches = lastRecords.filter((r) => (r.question || '').trim() === q).reverse();
    renderSpeakHistory(matches);
  }

  // ---------- 标签切换 ----------
  function switchTab(name) {
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    $('#tab-practice').classList.toggle('hidden', name !== 'practice');
    $('#tab-listening').classList.toggle('hidden', name !== 'listening');
    $('#tab-history').classList.toggle('hidden', name !== 'history');
    if (name === 'history') loadRecords();
  }

  // ---------- 事件绑定 ----------
  function bind() {
    $$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

    $('#btn-record').addEventListener('click', () => {
      if (recording) stopRecording(); else startRecording();
    });
    $('#btn-rerecord').addEventListener('click', () => {
      audioBlob = null;
      pendingAudioFile = null;
      const ap = $('#audio-preview'); ap.classList.add('hidden'); ap.removeAttribute('src');
      $('#btn-rerecord').classList.add('hidden');
      if (!recording) startRecording();
    });
    $('#btn-save').addEventListener('click', saveRecord);
    $('#btn-score').addEventListener('click', autoScore);
    $('#btn-clear').addEventListener('click', () => { resetForm(); });
    $('#btn-cancel-edit').addEventListener('click', () => { resetForm(); switchTab('practice'); });
    $('#transcript').addEventListener('input', updateScoreBtnState);

    // 口语题库出题流程操作
    $('#speak-topic-pick').addEventListener('change', () => {
      const v = $('#speak-topic-pick').value;
      if (v === 'all') {
        speakScope = null;
        speakTopicSeq = [];
        speakIdx = 0;
        loadSpeakQuestion();
      } else {
        startSpeakTopic(Number(v));
      }
    });
    $('#btn-speak-next').addEventListener('click', nextSpeak);
    $('#btn-speak-prev').addEventListener('click', prevSpeak);
    $('#btn-speak-retry').addEventListener('click', () => {
      deleteSpeakCard(); // 清空本题卡片缓存（重新开始）
      clearAnswerOnly();
      setStatus('已清空作答，请重新回答本题');
    });
    $('#btn-ai-demo').addEventListener('click', playAIDemo);
    $('#btn-speak-mine').addEventListener('click', viewMyModels);
    document.querySelectorAll('#speak-actions [data-speak-part]').forEach((b) => {
      b.addEventListener('click', () => {
        currentMode = b.dataset.speakPart;
        $$('#mode-chips .chip').forEach((x) => x.classList.toggle('active', x.textContent === currentMode));
        buildTopicPick();
        startSpeakPart(currentMode);
      });
    });

    $('#btn-export').addEventListener('click', () => {
      if (serverOnline) window.location.href = '/api/export';
      else {
        const list = readOfflineRecords();
        const blob = new Blob([JSON.stringify(list, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'ielts-records-offline.json';
        a.click();
      }
    });

    $('#filter-mode').addEventListener('change', () => loadRecords());
    $('#search').addEventListener('input', () => loadRecords());

    // 听力听写
    $('#listen-bank').addEventListener('change', () => {
      listenGroupSel[listenBankId] = $('#listen-group').value;
      listenBankId = $('#listen-bank').value;
      loadBankGroups();
    });
    $('#listen-group').addEventListener('change', () => {
      listenGroupSel[listenBankId] = $('#listen-group').value;
      updateWrongEntryUI();
      updateBankStats();
    });
    $('#btn-listen-start').addEventListener('click', () => {
      const gid = $('#listen-group').value;
      if (gid === 'wrong') {
        const q = currentBankQueued();
        if (q.length) {
          const pool = q.slice();
          listenPickQueue = listenPickQueue.filter((x) => x.bank !== listenBankId);
          updateWrongEntryUI();
          startListenRound(pool, '错题单练');
          return;
        }
      }
      startListenRound();
    });
    $('#btn-listen-view-wrong').addEventListener('click', openWrongView);
    $('#btn-listen-reset').addEventListener('click', () => {
      const b = currentBank(); if (!b) return;
      const key = b.id + '|' + $('#listen-group').value;
      if (seqCheckpoints[key]) {
        delete seqCheckpoints[key];
        saveObj(SEQ_CP_KEY, seqCheckpoints);
      }
      const s = $('#listen-stats');
      s.textContent = '✅ 已重置本分组批次进度（下次从头开始）';
      setTimeout(() => updateBankStats(), 1500);
    });
    $('#btn-wrong-back').addEventListener('click', closeWrongView);
    $('#wrong-filter-bank').addEventListener('change', renderWrongList);
    $('#wrong-sort').addEventListener('change', renderWrongList);
    $('#wrong-search').addEventListener('input', renderWrongList);
    $('#btn-listen-play').addEventListener('click', () => { if (listenCurrent) speakListenWord(listenCurrent.w); });
    $('#btn-listen-slow').addEventListener('click', () => {
      listenSlow = !listenSlow;
      $('#btn-listen-slow').classList.toggle('playing', listenSlow);
      if (listenCurrent && !listenChecked) speakListenWord(listenCurrent.w);
    });
    $('#btn-listen-hint').addEventListener('click', () => {
      const h = $('#listen-hint-text');
      if (listenCurrent) {
        const dm = displayMeaningOf(listenCurrent);
        h.textContent = dm || '（无释义）';
        h.classList.remove('hidden');
      }
    });
    $('#btn-listen-check').addEventListener('click', checkListenWord);
    $('#btn-listen-next').addEventListener('click', nextListenWord);
    $('#listen-input').addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (!listenChecked) checkListenWord();
        else if (!listenQueue.length) finishListenRound();
        else nextListenWord();
      }
    });
    $('#btn-listen-review').addEventListener('click', () => {
      if (listenWrong.length) startListenRound(listenWrong.slice(), '本轮错词复习');
    });
    $('#btn-listen-again').addEventListener('click', () => startListenRound());
    $('#btn-listen-save').addEventListener('click', saveListenRecord);

    // 检测服务状态
    fetch('/api/records').then(() => setServerOnline(true)).catch(() => setServerOnline(false));
  }

  // ---------- 启动 ----------
  buildModeChips();
  buildTopicPick();
  buildScoreFields();
  buildFilterMode();
  initListening();
  updateSttHint();
  updateScoreBtnState();
  bind();

  // 全局错误横幅（便于定位问题）
  window.addEventListener('error', (ev) => {
    showBanner('⚠️ 页面脚本错误：' + (ev.message || '未知错误') + ' —— 请尝试 Cmd+Shift+R 强制刷新；若持续出现请反馈此信息');
  });
})();
