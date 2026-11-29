(() => {
  'use strict';

  // ---------- Constants ----------

  const SCENES = [
    ['intro', '自己紹介'],
    ['smalltalk', '雑談'],
    ['hearing', 'ヒアリング'],
    ['flow', '購入の流れ'],
    ['costs', '費用'],
    ['risks', 'リスク'],
    ['closing', 'クロージング'],
    ['repair', '聞き返し'],
  ];
  const SCENE_LABEL = Object.fromEntries(SCENES);
  const TYPE_LABEL = { speak: '言う', listen: '聞く' };

  // Days until a card comes back, for box 1..5.
  const INTERVALS = [0, 1, 3, 7, 14];
  const MAX_BOX = INTERVALS.length;

  const KEYS = {
    records: 'eikaiwa.records',
    settings: 'eikaiwa.settings',
    daily: 'eikaiwa.daily',
    streak: 'eikaiwa.streak',
    unlock: 'eikaiwa.unlock',
  };
  const DEFAULT_SETTINGS = { v: 2, scenes: [], type: 'all', speed: 1, newPerDay: 0, voiceURI: '', dlgShowJa: true, dlgHideMine: false, dlgShowSounds: true };
  const MAX_NEW_PER_DAY = 200;
  const MAX_RECORD_SECONDS = 30;

  // Same rule as scripts/generate-audio.mjs: the id becomes a file name.
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
  // A key in an audio manifest: a card id or dialogue line key, or <key>.s<n> for its n-th sentence.
  const AUDIO_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.s[1-9][0-9]*)?$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  // Same function as splitSentences in scripts/generate-audio.mjs. Keep the two in step:
  // the n-th sentence found here is played from audio/<id>.s<n>.mp3.
  const ABBREVIATION_RE = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|vs|e\.g|i\.e|a\.m|p\.m|U\.S)\.\s*$/i;

  function splitSentences(text) {
    const out = [];
    const re = /[.!?]+["')\]]*\s+/g;
    let start = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const sentence = text.slice(start, end).trim();
      if (!sentence || ABBREVIATION_RE.test(sentence)) continue;
      out.push(sentence);
      start = end;
    }
    const rest = text.slice(start).trim();
    if (rest) out.push(rest);
    return out;
  }

  const sentenceKey = (id, n) => `${id}.s${n}`;

  // ---------- Small helpers ----------

  const $ = (sel) => document.querySelector(sel);
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (typeof v === 'string' ? v.trim() : '');

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value == null || value === false) continue;
        if (key === 'class') el.className = value;
        else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
        else if (value === true) el.setAttribute(key, '');
        else el.setAttribute(key, String(value));
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false || child === '') continue;
      el.append(child instanceof Node ? child : String(child));
    }
    return el;
  }

  const ICONS = {
    play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
    mic: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>',
    stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor"/></svg>',
    compare: '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="14" width="4" height="6" rx="1.5"/><rect x="17" y="14" width="4" height="6" rx="1.5"/></svg>',
  };

  function icon(name) {
    const span = document.createElement('span');
    span.style.display = 'contents';
    span.innerHTML = ICONS[name];
    return span;
  }

  const pad = (n) => String(n).padStart(2, '0');

  // Local dates as YYYY-MM-DD, so the day changes at local midnight (not 09:00 JST).
  function dateStr(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  function todayStr() {
    return dateStr(new Date());
  }
  function addDays(s, n) {
    const [y, m, d] = s.split('-').map(Number);
    return dateStr(new Date(y, m - 1, d + n));
  }
  function formatDate(s) {
    const [, m, d] = s.split('-').map(Number);
    return `${m}月${d}日`;
  }
  function relativeDay(s) {
    const t = todayStr();
    if (s <= t) return '今日';
    if (s === addDays(t, 1)) return '明日';
    return formatDate(s);
  }

  function shuffle(list) {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function norm(s) {
    return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'");
  }

  let toastTimer = 0;
  function toast(message) {
    const el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
  }

  // ---------- Storage ----------

  let storageOk = true;

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (raw == null) return fallback;
      return JSON.parse(raw) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      if (storageOk) toast('記録を保存できませんでした。プライベートブラウズでは保存されないことがあります。');
      storageOk = false;
      return false;
    }
  }

  function checkStorage() {
    try {
      localStorage.setItem('eikaiwa.test', '1');
      localStorage.removeItem('eikaiwa.test');
    } catch {
      storageOk = false;
    }
  }

  // ---------- State ----------

  let cards = [];
  let cardById = new Map();
  let manifest = {};
  let records = {};
  let settings = { ...DEFAULT_SETTINGS };
  let daily = null;
  let streak = { last: null, days: 0 };
  let loaded = false;

  // Dialogues (dialogues.json) load on their own: a problem there never stops card practice.
  let dialogues = [];
  let dialogueManifest = {};
  let dialogueError = '';
  let dialogueWarnings = [];
  const dlg = {
    id: null, // open dialogue, or null for the list
    phase: 'idle', // idle | playing | single | waiting (my hidden line) | revealed (my line just shown)
    current: -1,
    revealed: new Set(),
  };

  const state = {
    view: 'practice',
    session: null, // { queue: [id], tally: {good, unsure, again}, date }
    revealed: false,
    status: '',
  };

  function cleanRecord(r) {
    if (!isPlainObject(r)) return null;
    const box = Math.min(MAX_BOX, Math.max(1, Math.trunc(Number(r.box)) || 1));
    const due = typeof r.due === 'string' && DATE_RE.test(r.due) ? r.due : todayStr();
    const count = Math.max(0, Math.trunc(Number(r.count)) || 0);
    const last = typeof r.last === 'string' && DATE_RE.test(r.last) ? r.last : null;
    return { box, due, count, last };
  }

  function getRecord(id) {
    return hasOwn(records, id) ? cleanRecord(records[id]) : null;
  }

  function cleanSettings(s) {
    const out = { ...DEFAULT_SETTINGS, scenes: [] };
    if (!isPlainObject(s)) return out;
    if (Array.isArray(s.scenes)) out.scenes = s.scenes.filter((x) => typeof x === 'string');
    if (['all', 'speak', 'listen'].includes(s.type)) out.type = s.type;
    if (s.speed === 0.75 || s.speed === 1) out.speed = s.speed;
    // Settings saved before version 2 had 10 new cards a day by default. From version 2 new cards
    // start only when chosen in the list, so an older saved value is reset to 0 once.
    const n = Math.trunc(Number(s.newPerDay));
    if (s.v >= 2 && Number.isFinite(n) && n >= 0 && n <= MAX_NEW_PER_DAY) out.newPerDay = n;
    if (typeof s.voiceURI === 'string') out.voiceURI = s.voiceURI;
    if (typeof s.dlgShowJa === 'boolean') out.dlgShowJa = s.dlgShowJa;
    if (typeof s.dlgHideMine === 'boolean') out.dlgHideMine = s.dlgHideMine;
    if (typeof s.dlgShowSounds === 'boolean') out.dlgShowSounds = s.dlgShowSounds;
    return out;
  }

  function saveSettings() {
    saveJSON(KEYS.settings, settings);
  }

  function getDaily() {
    const t = todayStr();
    if (!isPlainObject(daily) || daily.date !== t || !Array.isArray(daily.newIds)) {
      daily = { date: t, newIds: [] };
    }
    return daily;
  }

  function cleanStreak(s) {
    if (isPlainObject(s) && typeof s.last === 'string' && DATE_RE.test(s.last) && Number.isInteger(s.days) && s.days > 0) {
      return { last: s.last, days: s.days };
    }
    return { last: null, days: 0 };
  }

  function currentStreak() {
    const t = todayStr();
    if (streak.last === t || streak.last === addDays(t, -1)) return streak.days;
    return 0;
  }

  function bumpStreak(t) {
    if (streak.last === t) return;
    streak = { last: t, days: streak.last === addDays(t, -1) ? streak.days + 1 : 1 };
    saveJSON(KEYS.streak, streak);
  }

  // ---------- Loading cards ----------

  class LoadError extends Error {
    constructor(title, detail, hint, snippet) {
      super(title);
      this.title = title;
      this.detail = detail;
      this.hint = hint;
      this.snippet = snippet;
    }
  }

  // sounds: the English sound rules for the sentence (linking, dropped sounds...), one string per point.
  function cleanSounds(v) {
    if (v == null) return { list: [], bad: false };
    if (!Array.isArray(v)) return { list: [], bad: true };
    return { list: v.map(str).filter(Boolean), bad: v.some((x) => typeof x !== 'string') };
  }

  function cleanTerm(t) {
    if (!isPlainObject(t)) return null;
    const ja = str(t.ja);
    const en = str(t.en);
    return ja || en ? { ja, en } : null;
  }

  function validateCards(data) {
    if (!Array.isArray(data)) {
      throw new LoadError(
        'cards.json の形が違います',
        'カード全体を [ と ] で囲んだ配列にしてください。',
        'ファイルの最初の文字が [ 、最後の文字が ] になっているか確かめてください。',
      );
    }
    const out = [];
    const warnings = [];
    const seen = new Set();
    data.forEach((raw, i) => {
      const where = `${i + 1}枚目`;
      if (!isPlainObject(raw)) {
        warnings.push(`${where}：カードが { } の形になっていないため、読み飛ばしました。`);
        return;
      }
      const id = str(raw.id);
      const label = id ? `${where}（${id}）` : where;
      if (!id) {
        warnings.push(`${label}：id がないため、読み飛ばしました。`);
        return;
      }
      if (!ID_RE.test(id)) {
        warnings.push(`${label}：id には半角英数字・ハイフン・アンダースコアだけを使ってください（先頭は英数字）。読み飛ばしました。`);
        return;
      }
      if (seen.has(id)) {
        warnings.push(`${label}：同じ id のカードが前にあるため、読み飛ばしました。`);
        return;
      }
      const ja = str(raw.ja);
      const en = str(raw.en);
      if (!ja || !en) {
        warnings.push(`${label}：ja か en が空のため、読み飛ばしました。`);
        return;
      }
      if (raw.type !== 'speak' && raw.type !== 'listen') {
        warnings.push(`${label}：type は speak か listen にしてください。読み飛ばしました。`);
        return;
      }
      let scene = str(raw.scene);
      if (!scene) {
        warnings.push(`${label}：scene がないため、「その他」に入れました。`);
        scene = 'other';
      } else if (!hasOwn(SCENE_LABEL, scene)) {
        warnings.push(`${label}：scene「${scene}」は決まった名前にないため、そのままの名前で表示します。`);
      }
      const sounds = cleanSounds(raw.sounds);
      if (sounds.bad) warnings.push(`${label}：sounds は文字列の配列（[ "…", "…" ]）にしてください。`);
      else if (!sounds.list.length) warnings.push(`${label}：英音法の説明（sounds）がありません。`);
      seen.add(id);
      out.push({
        id,
        scene,
        type: raw.type,
        ja,
        en,
        alt: str(raw.alt),
        chunks: Array.isArray(raw.chunks) ? raw.chunks.map(cleanChunk).filter(Boolean) : [],
        stress: str(raw.stress),
        term: cleanTerm(raw.term),
        notes: str(raw.notes),
        sounds: sounds.list,
      });
    });
    return { cards: out, warnings };
  }

  function jsonLoadError(err, text) {
    const message = String((err && err.message) || err);
    let line = 0;
    let col = 0;
    let m = /line (\d+) column (\d+)/i.exec(message);
    if (m) {
      line = Number(m[1]);
      col = Number(m[2]);
    } else if ((m = /position (\d+)/i.exec(message))) {
      const pos = Number(m[1]);
      const before = text.slice(0, pos);
      line = before.split('\n').length;
      col = pos - before.lastIndexOf('\n');
    }
    let snippet = null;
    if (line) {
      const lines = text.split('\n');
      const from = Math.max(0, line - 3);
      snippet = lines
        .slice(from, line + 1)
        .map((l, i) => `${String(from + i + 1).padStart(4)} | ${l}`)
        .join('\n');
    }
    return new LoadError(
      'cards.json の書き方に誤りがあります',
      `${line ? `${line}行目の${col}文字目あたりを確かめてください。` : ''}（ブラウザのメッセージ：${message}）`,
      'よくある原因：最後の項目やカードのあとに余計な「,」がある、カードとカードの間の「,」が抜けている、" を全角の “ ” で書いている。',
      snippet,
    );
  }

  async function loadCards() {
    let res;
    try {
      res = await fetch('cards.json', { cache: 'no-cache' });
    } catch {
      throw new LoadError(
        'cards.json を読み込めませんでした',
        '通信ができなかったか、ファイルを直接開いています。',
        location.protocol === 'file:'
          ? 'index.html を直接開くと読み込めません。このフォルダで python3 -m http.server 8000 を実行し、http://localhost:8000 を開いてください。'
          : '電波の状態を確かめて、ページを再読み込みしてください。',
      );
    }
    if (!res.ok) {
      throw new LoadError(
        'cards.json を読み込めませんでした',
        `サーバーの応答：${res.status}`,
        'cards.json が index.html と同じ場所にあるか確かめてください。',
      );
    }
    const text = (await res.text()).replace(/^﻿/, '');
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw jsonLoadError(err, text);
    }
    return validateCards(data);
  }

  async function loadManifest() {
    try {
      const res = await fetch('audio/manifest.json', { cache: 'no-cache' });
      if (!res.ok) return {};
      const data = await res.json();
      if (!isPlainObject(data)) return {};
      const out = {};
      for (const [id, entry] of Object.entries(data)) {
        if (AUDIO_KEY_RE.test(id) && isPlainObject(entry) && typeof entry.hash === 'string' && entry.hash) out[id] = { hash: entry.hash };
      }
      return out;
    } catch (err) {
      console.warn('audio/manifest.json を読めなかったため、読み上げ機能を使います。', err);
      return {};
    }
  }

  function validateDialogues(data) {
    if (!Array.isArray(data)) return { list: [], warnings: [], error: 'dialogues.json は [ と ] で囲んだ配列にしてください。' };
    const list = [];
    const warnings = [];
    const seen = new Set();
    data.forEach((raw, i) => {
      const where = `${i + 1}つ目の会話`;
      const id = isPlainObject(raw) ? str(raw.id) : '';
      if (!id || !ID_RE.test(id) || seen.has(id)) {
        warnings.push(`${where}：id がないか、使えない文字が入っているか、ほかの会話と同じため、読み飛ばしました。`);
        return;
      }
      const me = str(raw.me);
      const lines = [];
      const noSounds = [];
      const badSounds = [];
      (Array.isArray(raw.lines) ? raw.lines : []).forEach((l, j) => {
        const speaker = isPlainObject(l) ? str(l.speaker) : '';
        const en = isPlainObject(l) ? str(l.en) : '';
        if (!speaker || !en) {
          warnings.push(`${where}（${id}）の${j + 1}行目：speaker か en が空のため、読み飛ばしました。`);
          return;
        }
        const sounds = cleanSounds(l.sounds);
        if (sounds.bad) badSounds.push(j + 1);
        else if (!sounds.list.length) noSounds.push(j + 1);
        // The key follows the line's position in the file, the same as scripts/generate-audio.mjs.
        lines.push({ speaker, en, ja: str(l.ja), sounds: sounds.list, key: `${id}-${j + 1}` });
      });
      if (badSounds.length) warnings.push(`${where}（${id}）の${badSounds.join('・')}行目：sounds は文字列の配列（[ "…", "…" ]）にしてください。`);
      if (noSounds.length) warnings.push(`${where}（${id}）の${noSounds.join('・')}行目：英音法の説明（sounds）がありません。`);
      if (!lines.length) {
        warnings.push(`${where}（${id}）：セリフがないため、読み飛ばしました。`);
        return;
      }
      seen.add(id);
      list.push({ id, title: str(raw.title) || id, me, lines });
    });
    return { list, warnings, error: '' };
  }

  async function loadDialogues() {
    let res;
    try {
      res = await fetch('dialogues.json', { cache: 'no-cache' });
    } catch {
      return { list: [], warnings: [], error: '会話の台本（dialogues.json）を読み込めませんでした。' };
    }
    if (res.status === 404) return { list: [], warnings: [], error: '' };
    if (!res.ok) return { list: [], warnings: [], error: `会話の台本（dialogues.json）を読み込めませんでした（サーバーの応答：${res.status}）。` };
    const text = (await res.text()).replace(/^﻿/, '');
    try {
      return validateDialogues(JSON.parse(text));
    } catch (err) {
      return { list: [], warnings: [], error: `dialogues.json の書き方に誤りがあります。${jsonLoadError(err, text).detail}` };
    }
  }

  async function loadDialogueManifest() {
    try {
      const res = await fetch('audio/dialogues/manifest.json', { cache: 'no-cache' });
      if (!res.ok) return {};
      const data = await res.json();
      const out = {};
      if (isPlainObject(data)) {
        for (const [key, entry] of Object.entries(data)) {
          if (AUDIO_KEY_RE.test(key) && isPlainObject(entry) && typeof entry.hash === 'string') out[key] = { hash: entry.hash };
        }
      }
      return out;
    } catch {
      return {};
    }
  }

  function audioUrl(id) {
    // ?v= changes when the sentence or voice changes, so a cached old mp3 is not reused.
    return `audio/${encodeURIComponent(id)}.mp3?v=${encodeURIComponent(manifest[id].hash)}`;
  }

  function sceneLabel(scene) {
    if (hasOwn(SCENE_LABEL, scene)) return SCENE_LABEL[scene];
    return scene === 'other' ? 'その他' : scene;
  }

  function sceneOrder() {
    const order = SCENES.map(([key]) => key);
    for (const c of cards) if (!order.includes(c.scene)) order.push(c.scene);
    return order;
  }

  // ---------- Spaced repetition ----------

  function matchesType(card) {
    return settings.type === 'all' || card.type === settings.type;
  }

  function filteredCards() {
    return cards.filter((c) => (settings.scenes.length === 0 || settings.scenes.includes(c.scene)) && matchesType(c));
  }

  function plan() {
    const today = todayStr();
    const review = [];
    const fresh = [];
    for (const c of filteredCards()) {
      const r = getRecord(c.id);
      if (!r) fresh.push(c);
      else if (r.due <= today) review.push(c);
    }
    const allowance = Math.max(0, settings.newPerDay - getDaily().newIds.length);
    return { review, fresh: fresh.slice(0, allowance), freshTotal: fresh.length, allowance };
  }

  function buildQueue() {
    const p = plan();
    // Overdue cards first; random order among cards due on the same day.
    const review = shuffle(p.review).sort((a, b) => (getRecord(a.id).due < getRecord(b.id).due ? -1 : getRecord(a.id).due > getRecord(b.id).due ? 1 : 0));
    return [...review, ...p.fresh].map((c) => c.id);
  }

  function remainingToday() {
    if (state.session) return state.session.queue.length;
    const p = plan();
    return p.review.length + p.fresh.length;
  }

  function nextReviewInfo() {
    const today = todayStr();
    let next = null;
    let count = 0;
    for (const c of filteredCards()) {
      const r = getRecord(c.id);
      if (!r || r.due <= today) continue;
      if (!next || r.due < next) {
        next = r.due;
        count = 1;
      } else if (r.due === next) {
        count++;
      }
    }
    return next ? `次の復習は${relativeDay(next)}（${count}枚）です。` : '';
  }

  function currentCard() {
    const s = state.session;
    while (s && s.queue.length) {
      const card = cardById.get(s.queue[0]);
      if (card) return card;
      s.queue.shift();
    }
    return null;
  }

  function nextBoxFor(result, box) {
    if (result === 'good') return Math.min(MAX_BOX, box + 1);
    if (result === 'again') return 1;
    return box;
  }

  function whenLabel(box) {
    const days = INTERVALS[box - 1];
    if (days === 0) return '今日もう一度';
    if (days === 1) return '明日';
    return `${days}日後`;
  }

  function startSession() {
    state.session = { queue: buildQueue(), tally: { good: 0, unsure: 0, again: 0 }, date: todayStr() };
    state.revealed = false;
    stopPlayback();
    discardRecording();
    renderPractice();
    renderStats();
    const card = currentCard();
    if (card && card.type === 'listen') playCardModel(card);
    else primePlayer();
  }

  function grade(result) {
    const card = currentCard();
    if (!card || !state.revealed) return;
    stopPlayback();
    discardRecording();

    const today = todayStr();
    const prev = getRecord(card.id);
    const box = nextBoxFor(result, prev ? prev.box : 1);
    const due = addDays(today, INTERVALS[box - 1]);
    records[card.id] = { box, due, count: (prev ? prev.count : 0) + 1, last: today };
    saveJSON(KEYS.records, records);

    if (!prev) {
      const d = getDaily();
      if (!d.newIds.includes(card.id)) d.newIds.push(card.id);
      saveJSON(KEYS.daily, d);
    }
    bumpStreak(today);

    const s = state.session;
    s.tally[result]++;
    s.queue.shift();
    // Box 1 comes back the same day: show it again later in this session.
    if (due <= today) s.queue.push(card.id);

    state.revealed = false;
    renderPractice();
    renderStats();

    const next = currentCard();
    if (next && next.type === 'listen') playCardModel(next);
  }

  // From the list: make a card come up in today's practice. The box stays as it is.
  // A card never practised gets a box 1 record due today, so it is not held back by the daily limit for new cards.
  function addToToday(card) {
    const today = todayStr();
    const prev = getRecord(card.id);
    records[card.id] = prev ? { ...prev, due: today } : { box: 1, due: today, count: 0, last: null };
    saveJSON(KEYS.records, records);
    const s = state.session;
    if (s && s.date === today && !s.queue.includes(card.id)) s.queue.push(card.id);
    const shown = filteredCards().some((c) => c.id === card.id);
    toast(shown ? '今日の練習に入れました。' : '今日の練習に入れました。練習の絞り込みに合わないので、絞り込みを外すと出ます。');
    renderStats();
    if (state.session) renderPractice();
  }

  function reveal() {
    if (!currentCard() || state.revealed) return;
    state.revealed = true;
    renderPractice();
  }

  // ---------- Playback ----------

  const player = new Audio();
  player.preload = 'auto';
  let playSeq = 0;
  let active = null; // { finish(ok) } for the clip that is playing now
  let primed = false;
  let silentUrl = null;
  let voice = null;
  let currentUtterance = null; // keep a reference so onend still fires (Chrome)

  function stopPlayback() {
    playSeq++;
    if (active) active.finish(false);
    try { player.pause(); } catch { /* ignore */ }
    if ('speechSynthesis' in window && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
    setStatus('');
  }

  function playMedia(url, rate) {
    return new Promise((resolve) => {
      let done = false;
      const onEnded = () => handle.finish(true);
      const onError = () => handle.finish(false);
      const handle = {
        finish(ok) {
          if (done) return;
          done = true;
          player.removeEventListener('ended', onEnded);
          player.removeEventListener('error', onError);
          if (active === handle) active = null;
          resolve(ok);
        },
      };
      if (active) active.finish(false);
      active = handle;
      player.addEventListener('ended', onEnded);
      player.addEventListener('error', onError);
      player.src = url;
      player.defaultPlaybackRate = rate;
      player.playbackRate = rate;
      const p = player.play();
      if (p && typeof p.then === 'function') {
        p.then(() => { primed = true; }, () => handle.finish(false));
      }
    });
  }

  function makeSilentWav() {
    const rate = 8000;
    const samples = 800;
    const buf = new ArrayBuffer(44 + samples);
    const v = new DataView(buf);
    const text = (offset, s) => { for (let i = 0; i < s.length; i++) v.setUint8(offset + i, s.charCodeAt(i)); };
    text(0, 'RIFF');
    v.setUint32(4, 36 + samples, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, rate, true);
    v.setUint32(28, rate, true);
    v.setUint16(32, 1, true);
    v.setUint16(34, 8, true);
    text(36, 'data');
    v.setUint32(40, samples, true);
    for (let i = 0; i < samples; i++) v.setUint8(44 + i, 128);
    return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
  }

  // iOS lets an <audio> element play without a tap only after it has played once from a tap.
  // Called from tap handlers, so that "own voice" can follow speech synthesis later.
  function primePlayer() {
    if (primed || active) return;
    if (!silentUrl) silentUrl = makeSilentWav();
    player.src = silentUrl;
    const p = player.play();
    if (p && typeof p.then === 'function') p.then(() => { primed = true; }, () => {});
  }

  // Apple ships joke voices and old robotic ones under en-US; they sound terrible for practice.
  const NOVELTY_VOICES = new Set([
    'Albert', 'Bad News', 'Bahh', 'Bells', 'Boing', 'Bubbles', 'Cellos', 'Good News', 'Jester', 'Organ',
    'Superstar', 'Trinoids', 'Whisper', 'Wobble', 'Zarvox', 'Fred', 'Junior', 'Kathy', 'Ralph',
    'Eddy', 'Flo', 'Grandma', 'Grandpa', 'Reed', 'Rocko', 'Sandy', 'Shelley',
    'ささやき声', 'オルガン', 'スーパースター', 'トリノイド', 'ベル', '道化', '震え', 'バッドニュース', 'グッドニュース', 'バブル', 'チェロ',
  ]);
  const GOOD_VOICES = {
    Ava: 20, Aria: 20, Jenny: 20, Zoe: 18, Allison: 16, Evan: 16, Samantha: 15, Michelle: 15, Guy: 15,
    Susan: 14, Nathan: 14, Tom: 14, Nicky: 12, Aaron: 12, Joelle: 12, Noelle: 12,
  };

  const baseVoiceName = (v) => v.name.replace(/\s*[(（].*$/, '').replace(/^(Microsoft|Google)\s+/, '').trim();

  function isUsableVoice(v) {
    if (!/^en[-_]US$/i.test(v.lang)) return false;
    if (/eloquence/i.test(v.voiceURI || '')) return false;
    return !NOVELTY_VOICES.has(baseVoiceName(v));
  }

  function voiceScore(v) {
    const label = `${v.name} ${v.voiceURI || ''}`;
    let score = 0;
    if (/premium|プレミアム/i.test(label)) score += 40;
    if (/natural|neural|online/i.test(label)) score += 35;
    if (/enhanced|拡張/i.test(label)) score += 30;
    if (/google/i.test(label)) score += 25;
    const base = baseVoiceName(v).split(/\s+/)[0];
    score += GOOD_VOICES[base] || 5;
    return score;
  }

  function usableVoices() {
    if (!('speechSynthesis' in window)) return [];
    return speechSynthesis.getVoices().filter(isUsableVoice).sort((a, b) => voiceScore(b) - voiceScore(a));
  }

  function pickVoice() {
    const voices = usableVoices();
    if (settings.voiceURI) {
      const chosen = voices.find((v) => v.voiceURI === settings.voiceURI);
      if (chosen) return chosen;
    }
    return voices[0] || null;
  }

  function speak(text, rate) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        resolve(false);
        return;
      }
      let done = false;
      let timer = 0;
      const handle = {
        finish(ok) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (active === handle) active = null;
          resolve(ok);
        },
      };
      if (active) active.finish(false);
      active = handle;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-US';
      u.rate = rate;
      if (voice) u.voice = voice;
      u.onend = () => handle.finish(true);
      u.onerror = () => handle.finish(false);
      // Some browsers drop onend; don't let a sequence hang forever.
      timer = setTimeout(() => handle.finish(true), Math.round((text.length * 110) / rate) + 2500);
      currentUtterance = u;
      if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
      speechSynthesis.speak(u);
    });
  }

  // Must be called synchronously from a tap: the first play() happens before any await.
  async function playModel(card) {
    const seq = playSeq;
    if (hasOwn(manifest, card.id)) {
      const ok = await playMedia(audioUrl(card.id), settings.speed);
      if (ok || seq !== playSeq) return ok;
      toast('音声ファイルを再生できなかったため、ブラウザの読み上げで再生します。');
    }
    primePlayer();
    return speak(card.en, settings.speed);
  }

  function playCardModel(card) {
    stopPlayback();
    const seq = playSeq;
    setStatus('お手本を再生しています');
    playModel(card).then((ok) => {
      if (seq === playSeq) setStatus(ok ? '' : '音声を再生できませんでした');
    });
  }

  // Sentences that can be heard one at a time. Text with a single sentence has none.
  function sentencesOf(text) {
    const list = splitSentences(text);
    return list.length >= 2 ? list : [];
  }

  const cardSentences = (card) => sentencesOf(card.en);

  // The per-sentence mp3s are used only when the manifest has exactly one for each sentence found here.
  // Otherwise the two sides disagree about where the sentences end, and the browser's voice reads the text.
  function hasSentenceAudio(list, key, count) {
    for (let n = 1; n <= count; n++) if (!hasOwn(list, sentenceKey(key, n))) return false;
    return !hasOwn(list, sentenceKey(key, count + 1));
  }

  // Must be called synchronously from a tap, like playModel. index starts at 0.
  async function playSentence(card, index) {
    const sentences = cardSentences(card);
    const text = sentences[index];
    if (!text) return false;
    const seq = playSeq;
    if (hasSentenceAudio(manifest, card.id, sentences.length)) {
      const ok = await playMedia(audioUrl(sentenceKey(card.id, index + 1)), settings.speed);
      if (ok || seq !== playSeq) return ok;
    }
    primePlayer();
    return speak(text, settings.speed);
  }

  function playCardSentence(card, index) {
    stopPlayback();
    const seq = playSeq;
    setStatus(`${index + 1}文目を再生しています`);
    playSentence(card, index).then((ok) => {
      if (seq === playSeq) setStatus(ok ? '' : '音声を再生できませんでした');
    });
  }

  async function playCompare() {
    const card = currentCard();
    if (!card) return;
    stopPlayback();
    const seq = playSeq;
    if (!rec.url && !rec.ready) {
      setStatus('先に録音してください');
      return;
    }
    setStatus('お手本を再生しています');
    await playModel(card);
    if (seq !== playSeq) return;
    const url = rec.url || (rec.ready ? await rec.ready : null);
    if (seq !== playSeq) return;
    if (!url) {
      setStatus('録音できませんでした。もう一度録音してください');
      return;
    }
    await new Promise((r) => setTimeout(r, 350)); // short gap between the two voices
    if (seq !== playSeq) return;
    setStatus('自分の声を再生しています');
    const ok = await playMedia(url, 1);
    if (seq === playSeq) setStatus(ok ? '' : '録音を再生できませんでした。もう一度「聞き比べ」を押してください');
  }

  function setStatus(text) {
    state.status = text;
    const el = document.getElementById('status-line');
    if (el) el.textContent = text;
  }

  // ---------- Recording ----------

  const rec = {
    supported: !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder),
    denied: false, // from the Permissions API
    failed: false, // getUserMedia said no device / not allowed
    state: 'idle', // idle | starting | recording
    stream: null,
    recorder: null,
    url: null,
    ready: null, // Promise<url|null> for the take being finalised
    timer: 0,
    startedAt: 0,
    gen: 0,
  };

  const micAvailable = () => rec.supported && !rec.denied && !rec.failed;

  function pickMime() {
    if (typeof MediaRecorder.isTypeSupported !== 'function') return '';
    const types = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    return types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  function releaseMic() {
    if (rec.stream) {
      for (const t of rec.stream.getTracks()) t.stop();
      rec.stream = null;
    }
  }

  // Stop a take in progress and throw it away.
  function cancelRecording() {
    if (rec.state === 'idle') return;
    rec.gen++;
    clearInterval(rec.timer);
    if (rec.recorder && rec.recorder.state !== 'inactive') {
      try { rec.recorder.stop(); } catch { /* ignore */ }
    }
    rec.recorder = null;
    rec.ready = null;
    releaseMic();
    rec.state = 'idle';
    updateRecUI();
  }

  // Also forget the last finished take (recordings are never stored).
  function discardRecording() {
    cancelRecording();
    rec.gen++;
    rec.ready = null;
    if (rec.url) {
      URL.revokeObjectURL(rec.url);
      rec.url = null;
    }
    updateRecUI();
  }

  function handleMicError(err) {
    const name = err && err.name;
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      rec.failed = true;
      toast('マイクが許可されていないため、録音ボタンを隠しました。使うときは、ブラウザの設定でマイクを許可してから再読み込みしてください。');
    } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      rec.failed = true;
      toast('マイクが見つからないため、録音ボタンを隠しました。');
    } else {
      toast('マイクを使えませんでした。ほかのアプリがマイクを使っていないか確かめてください。');
    }
    renderPractice();
  }

  async function startRecording() {
    if (rec.state !== 'idle' || !currentCard()) return;
    stopPlayback();
    discardRecording();
    const gen = ++rec.gen;
    rec.state = 'starting';
    updateRecUI();

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (gen !== rec.gen) return;
      rec.state = 'idle';
      updateRecUI();
      handleMicError(err);
      return;
    }
    if (gen !== rec.gen || rec.state !== 'starting') {
      for (const t of stream.getTracks()) t.stop();
      return;
    }

    const mime = pickMime();
    let recorder;
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      try {
        recorder = new MediaRecorder(stream);
      } catch {
        for (const t of stream.getTracks()) t.stop();
        rec.state = 'idle';
        rec.failed = true;
        toast('このブラウザでは録音できませんでした。');
        renderPractice();
        return;
      }
    }

    const chunks = [];
    rec.stream = stream;
    rec.recorder = recorder;
    rec.ready = new Promise((resolve) => {
      recorder.addEventListener('dataavailable', (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      });
      recorder.addEventListener('stop', () => {
        if (gen !== rec.gen) {
          resolve(null);
          return;
        }
        const blob = new Blob(chunks, { type: recorder.mimeType || mime || 'audio/mp4' });
        rec.url = blob.size > 0 ? URL.createObjectURL(blob) : null;
        rec.recorder = null;
        resolve(rec.url);
        updateRecUI();
      });
    });

    recorder.start();
    rec.state = 'recording';
    rec.startedAt = Date.now();
    rec.timer = setInterval(onRecTick, 250);
    updateRecUI();
    setStatus('録音しています。言い終えたら「止める」を押してください');
  }

  function onRecTick() {
    const sec = (Date.now() - rec.startedAt) / 1000;
    const el = document.getElementById('rec-time');
    if (el) el.textContent = formatSeconds(sec);
    if (sec >= MAX_RECORD_SECONDS) {
      stopRecording(false);
      setStatus(`${MAX_RECORD_SECONDS}秒たったので録音を止めました。「聞き比べ」で再生できます`);
    }
  }

  function stopRecording(thenCompare) {
    if (rec.state !== 'recording') return;
    clearInterval(rec.timer);
    rec.state = 'idle';
    try { rec.recorder.stop(); } catch { /* ignore */ }
    // Release the mic before playing back; otherwise iOS plays quietly through the earpiece.
    releaseMic();
    updateRecUI();
    if (thenCompare) playCompare();
    else setStatus('');
  }

  function onRecClick() {
    if (rec.state === 'recording') stopRecording(true);
    else if (rec.state === 'idle') startRecording();
  }

  const formatSeconds = (sec) => `0:${pad(Math.min(59, Math.floor(sec)))}`;

  function fillRecButton(btn) {
    btn.dataset.state = rec.state;
    btn.disabled = rec.state === 'starting';
    if (rec.state === 'recording') {
      btn.replaceChildren(icon('stop'), h('span', null, '止める ', h('span', { class: 'rec-time', id: 'rec-time' }, formatSeconds((Date.now() - rec.startedAt) / 1000))));
    } else if (rec.state === 'starting') {
      btn.replaceChildren(icon('mic'), '準備中');
    } else {
      btn.replaceChildren(icon('mic'), rec.url ? '録り直す' : '録音');
    }
    return btn;
  }

  function updateRecUI() {
    const btn = document.getElementById('btn-rec');
    if (btn) fillRecButton(btn);
    const cmp = document.getElementById('btn-compare');
    if (cmp) cmp.disabled = !rec.url || rec.state !== 'idle';
  }

  // ---------- Rendering: practice ----------

  function stressNodes(text) {
    // Runs of 2+ capitals are the stressed part: "BUDGET", "kaGAwa".
    const out = [];
    const re = /[A-Z]{2,}(?:'[A-Z]+)?/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(h('strong', null, m[0]));
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  // One entry of chunks: { en: the pattern, ja: what it means, ex: an example sentence, exJa: the example in Japanese }.
  // A plain string is the pattern alone.
  function cleanChunk(raw) {
    if (typeof raw === 'string') return raw.trim() ? { en: raw.trim(), ja: '', ex: '', exJa: '' } : null;
    if (!isPlainObject(raw)) return null;
    const en = str(raw.en);
    return en ? { en, ja: str(raw.ja), ex: str(raw.ex), exJa: str(raw.exJa) } : null;
  }

  function chunkList(chunks) {
    return h('ul', { class: 'chunk-list' }, chunks.map((c) =>
      h('li', { class: 'chunk' },
        h('span', { class: 'chunk-en', lang: 'en' }, c.en),
        c.ja ? h('span', { class: 'chunk-ja' }, c.ja) : null,
        c.ex
          ? h('span', { class: 'chunk-ex' },
            h('span', { class: 'chunk-ex-label' }, '例'),
            h('span', { class: 'chunk-ex-body' },
              h('span', { lang: 'en' }, c.ex),
              c.exJa ? h('span', { class: 'chunk-ex-ja' }, c.exJa) : null,
            ),
          )
          : null,
      ),
    ));
  }

  function detailItems(card) {
    const items = [];
    if (card.stress) items.push(['強く読むところ', h('span', { class: 'stress', lang: 'en' }, stressNodes(card.stress))]);
    if (card.sounds.length) items.push(['英音法', soundList(card.sounds)]);
    if (card.alt) items.push(['言い換え', h('span', { lang: 'en' }, card.alt)]);
    if (card.chunks.length) items.push(['使える型', chunkList(card.chunks)]);
    if (card.term) {
      items.push(['用語', h('span', null, card.term.ja, card.term.ja && card.term.en ? ' → ' : '', card.term.en ? h('span', { class: 'term-en', lang: 'en' }, card.term.en) : null)]);
    }
    if (card.notes) items.push(['メモ', card.notes]);
    return items;
  }

  // English words inside Japanese text get lang="en", so they are set in the English face like the rest of the app.
  // A letter right after katakana (the T of フラップT) stays Japanese.
  function langNodes(text) {
    const out = [];
    const re = /[A-Za-z][A-Za-z']*(?: [A-Za-z][A-Za-z']*)*/g;
    let last = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > 0 && /[ァ-ヶー]/.test(text[m.index - 1])) continue;
      if (m.index > last) out.push(text.slice(last, m.index));
      out.push(h('span', { lang: 'en' }, m[0]));
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
  }

  function soundList(sounds) {
    // "Could you → クッジュー：explanation" — the part before the first full-width colon is what to look for, so it is bold.
    const item = (s) => {
      const i = s.indexOf('：');
      return i > 0 ? h('li', null, h('strong', null, langNodes(s.slice(0, i))), langNodes(s.slice(i))) : h('li', null, langNodes(s));
    };
    return h('ul', { class: 'sound-list' }, sounds.map(item));
  }

  function dlOf(items) {
    return h('dl', null, items.map(([dt, dd]) => h('div', null, h('dt', null, dt), h('dd', null, dd))));
  }

  // The answer in English. With two or more sentences, each gets its own line and a button that plays just that sentence.
  function renderAnswerEnglish(card) {
    const sentences = cardSentences(card);
    if (!sentences.length) return h('p', { class: 'answer-en', lang: 'en' }, card.en);
    return h('div', { class: 'answer-en answer-sentences' },
      sentences.map((text, i) =>
        h('div', { class: 'sentence' },
          h('button', { type: 'button', class: 'sentence-play', 'aria-label': `${i + 1}文目を聞く`, onclick: () => playCardSentence(card, i) }, icon('play')),
          h('span', { lang: 'en' }, text),
        ),
      ),
    );
  }

  function renderAnswer(card) {
    const wrap = h('div', { class: 'answer' }, renderAnswerEnglish(card));
    if (card.type === 'listen') {
      wrap.append(h('p', { class: 'answer-ja' }, card.ja));
      if (card.sounds.length) wrap.append(dlOf([['英音法', soundList(card.sounds)]]));
      return wrap;
    }
    const items = detailItems(card);
    if (items.length) wrap.append(dlOf(items));
    return wrap;
  }

  function speedToggle() {
    const group = h('div', { class: 'speed', role: 'group', 'aria-label': 'お手本の速さ' });
    for (const v of [0.75, 1]) {
      group.append(h('button', { type: 'button', 'data-speed': v, 'aria-pressed': String(settings.speed === v), onclick: () => setSpeed(v) }, v === 1 ? '1×' : '0.75×'));
    }
    return group;
  }

  function setSpeed(v) {
    settings.speed = v;
    saveSettings();
    for (const b of document.querySelectorAll('.speed button')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === v));
  }

  function boxBadge(r) {
    return r ? h('span', { class: 'badge' }, `箱${r.box}`) : h('span', { class: 'badge badge-new' }, '新規');
  }

  function renderPractice() {
    const body = $('#practice-body');
    const bar = $('#practice-bar');
    body.replaceChildren();
    bar.replaceChildren();
    if (!loaded) return;
    if (!state.session) renderStart(body, bar);
    else if (!currentCard()) renderDone(body, bar);
    else renderCard(body, bar, currentCard());
  }

  function renderStart(body, bar) {
    const p = plan();
    const total = p.review.length + p.fresh.length;
    const panel = h('section', { class: 'panel' }, h('h2', null, '今日の練習'));
    if (!cards.length) {
      panel.append(h('p', null, 'カードがありません。cards.json にカードを足してください。'));
    } else if (!filteredCards().length) {
      panel.append(h('p', null, 'この絞り込みに合うカードはありません。上の「絞り込み」で選び直してください。'));
    } else {
      panel.append(
        h('p', { class: 'big-number' }, String(total), h('small', null, '枚')),
        h('p', { class: 'breakdown' }, `復習 ${p.review.length}枚・新しいカード ${p.fresh.length}枚`),
      );
      if (total === 0) panel.append(h('p', null, '今日の分は終わっています。'));
      if (settings.newPerDay === 0 && p.freshTotal > 0) {
        panel.append(h('p', { class: 'hint' }, 'まだ練習していないカードは、「一覧」でカードを開いて「今日の練習に入れる」を押すと出ます。'));
      } else if (p.freshTotal > p.fresh.length && p.allowance === 0) {
        panel.append(h('p', { class: 'hint' }, `新しいカードは、今日の上限（${settings.newPerDay}枚）まで始めました。上限は「設定」で変えられます。`));
      }
      const next = total === 0 ? nextReviewInfo() : '';
      if (next) panel.append(h('p', { class: 'hint' }, next));
    }
    body.append(panel);
    if (total > 0) {
      bar.append(h('button', { type: 'button', class: 'btn btn-primary', id: 'btn-start', onclick: startSession }, '練習を始める'));
    }
  }

  function renderDone(body, bar) {
    const t = state.session.tally;
    const next = nextReviewInfo();
    body.append(
      h('section', { class: 'panel' },
        h('h2', null, 'おつかれさまでした'),
        h('p', null, '今日の分は、ここまでです。'),
        h('ul', { class: 'tally' },
          h('li', null, h('b', null, String(t.good)), 'できた'),
          h('li', null, h('b', null, String(t.unsure)), 'あやしい'),
          h('li', null, h('b', null, String(t.again)), 'できなかった'),
        ),
        next ? h('p', { class: 'hint' }, next) : null,
      ),
    );
    bar.append(h('button', { type: 'button', class: 'btn', onclick: () => { state.session = null; renderPractice(); renderStats(); } }, '最初の画面に戻る'));
  }

  function renderCard(body, bar, card) {
    const r = getRecord(card.id);
    const listen = card.type === 'listen';
    const article = h('article', { class: 'card', 'aria-label': `${sceneLabel(card.scene)}・${TYPE_LABEL[card.type]}` },
      h('div', { class: 'card-meta' },
        h('span', { class: 'badge' }, sceneLabel(card.scene)),
        h('span', { class: `badge badge-type-${card.type}` }, TYPE_LABEL[card.type]),
        boxBadge(r),
        speedToggle(),
      ),
    );

    if (!listen) {
      article.append(h('p', { class: 'prompt-ja' }, card.ja));
      if (!state.revealed) article.append(h('p', { class: 'prompt-hint' }, '英語で声に出して言ってから、答えを見てください。'));
    } else if (!state.revealed) {
      const sentences = cardSentences(card);
      article.append(
        h('div', { class: 'listen-prompt' },
          h('p', null, 'お客さんの言葉を聞き取ってください。'),
          h('button', { type: 'button', class: 'listen-play', onclick: () => playCardModel(card) }, icon('play'), sentences.length ? 'まとめて聞く' : '聞く'),
          sentences.length
            ? h('div', { class: 'sentence-buttons', role: 'group', 'aria-label': '1文ずつ聞く' },
              sentences.map((_, i) =>
                h('button', { type: 'button', onclick: () => playCardSentence(card, i) }, icon('play'), `${i + 1}文目`),
              ),
            )
            : null,
        ),
      );
    }
    if (state.revealed) article.append(renderAnswer(card));
    body.append(article);

    bar.append(h('p', { class: 'status-line', id: 'status-line', 'aria-live': 'polite' }, state.status));

    if (!state.revealed) {
      bar.append(h('button', { type: 'button', class: 'btn btn-primary', id: 'btn-reveal', onclick: reveal }, '答えを見る'));
    } else {
      const audioRow = h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', id: 'btn-play', onclick: () => playCardModel(card) }, icon('play'), 'お手本'),
      );
      if (micAvailable()) {
        audioRow.append(
          fillRecButton(h('button', { type: 'button', class: 'btn btn-rec', id: 'btn-rec', onclick: onRecClick })),
          h('button', { type: 'button', class: 'btn', id: 'btn-compare', onclick: playCompare, disabled: !rec.url || rec.state !== 'idle' }, icon('compare'), '聞き比べ'),
        );
      }
      bar.append(audioRow);

      const box = r ? r.box : 1;
      const grades = listen
        ? [['again', '聞き取れなかった', 'btn-again'], ['good', '聞き取れた', 'btn-good']]
        : [['again', '言えなかった', 'btn-again'], ['unsure', 'あやしい', 'btn-unsure'], ['good', '言えた', 'btn-good']];
      bar.append(
        h('div', { class: 'row' },
          grades.map(([result, label, cls]) =>
            h('button', { type: 'button', class: `btn ${cls}`, 'data-grade': result, onclick: () => grade(result) },
              h('span', null, label, h('span', { class: 'sub' }, whenLabel(nextBoxFor(result, box)))),
            ),
          ),
        ),
      );
    }
    bar.append(h('p', { class: 'keys-hint' }, 'キー操作：Space 答え ／ 1・2・3 記録 ／ P お手本 ／ R 録音'));
  }

  // ---------- Rendering: filter, stats ----------

  function renderFilter() {
    const counts = {};
    for (const c of cards) if (matchesType(c)) counts[c.scene] = (counts[c.scene] || 0) + 1;

    const chips = $('#scene-chips');
    chips.replaceChildren();
    const total = cards.filter(matchesType).length;
    chips.append(chip('すべて', settings.scenes.length === 0, total, () => { settings.scenes = []; onFilterChange(); }));
    for (const scene of sceneOrder()) {
      chips.append(chip(sceneLabel(scene), settings.scenes.includes(scene), counts[scene] || 0, (checked) => {
        settings.scenes = checked ? [...new Set([...settings.scenes, scene])] : settings.scenes.filter((s) => s !== scene);
        onFilterChange();
      }));
    }

    const seg = $('#type-seg');
    seg.replaceChildren();
    for (const [value, label] of [['all', 'すべて'], ['speak', '言う'], ['listen', '聞く']]) {
      const input = h('input', { type: 'radio', name: 'type', value });
      input.checked = settings.type === value;
      input.addEventListener('change', () => { settings.type = value; onFilterChange(); });
      seg.append(h('label', null, input, label));
    }

    const sceneText = settings.scenes.length ? settings.scenes.map(sceneLabel).join('・') : 'すべての場面';
    const typeText = settings.type === 'all' ? '言う・聞く' : TYPE_LABEL[settings.type];
    $('#filter-summary').textContent = `${sceneText} ／ ${typeText}`;
  }

  function chip(label, checked, count, onChange) {
    const input = h('input', { type: 'checkbox' });
    input.checked = checked;
    input.addEventListener('change', () => onChange(input.checked));
    return h('label', { class: `chip${count ? '' : ' is-empty'}` }, input, label, h('small', null, String(count)));
  }

  function onFilterChange() {
    saveSettings();
    stopPlayback();
    discardRecording();
    state.session = null;
    state.revealed = false;
    renderFilter();
    renderPractice();
    renderStats();
  }

  function renderStats() {
    $('#stat-left').textContent = loaded ? String(remainingToday()) : '–';
    $('#stat-streak').textContent = String(currentStreak());
  }

  // ---------- Rendering: list ----------

  function renderList() {
    const body = $('#list-body');
    body.replaceChildren();
    if (!loaded) return;

    const counts = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const c of cards) {
      const r = getRecord(c.id);
      counts[r ? r.box : 0]++;
    }
    $('#box-summary').replaceChildren(
      h('span', { class: 'badge badge-new' }, `新規：${counts[0]}枚`),
      ...[1, 2, 3, 4, 5].map((b) => h('span', { class: 'badge' }, `箱${b}：${counts[b]}枚`)),
    );

    const q = norm($('#search').value.trim());
    const match = (c) => !q || norm(c.ja).includes(q) || norm(c.en).includes(q) || norm(c.alt).includes(q);
    let shown = 0;
    for (const scene of sceneOrder()) {
      const list = cards.filter((c) => c.scene === scene && match(c));
      if (!list.length) continue;
      shown += list.length;
      body.append(
        h('section', { class: 'scene-group' },
          h('h2', null, sceneLabel(scene), h('small', null, `${list.length}枚`)),
          h('ul', { class: 'card-list' }, list.map(listItem)),
        ),
      );
    }
    if (!shown) body.append(h('p', { class: 'empty' }, cards.length ? '見つかりませんでした。' : 'カードがありません。'));
  }

  function listItem(card) {
    const r = getRecord(card.id);
    const items = detailItems(card);
    if (card.type === 'listen') items.unshift(['日本語', card.ja]);
    items.push(['記録', r ? `箱${r.box}・次に出す日 ${relativeDay(r.due)}・${r.count}回練習` : 'まだ練習していません']);
    return h('li', null,
      h('details', { class: 'card-row' },
        h('summary', null,
          h('span', { class: 'row-ja' }, card.ja),
          h('span', { class: 'row-badges' }, boxBadge(r), h('span', { class: `badge badge-type-${card.type}` }, TYPE_LABEL[card.type])),
          h('span', { class: 'row-en', lang: 'en' }, card.en),
        ),
        h('div', { class: 'row-detail' },
          dlOf(items),
          h('button', { type: 'button', class: 'btn', onclick: () => playCardModel(card) }, icon('play'), 'お手本を聞く'),
          r && r.due <= todayStr()
            ? h('button', { type: 'button', class: 'btn', disabled: true }, '今日の練習に入っています')
            : h('button', { type: 'button', class: 'btn btn-primary', onclick: (e) => {
              addToToday(card);
              const b = e.currentTarget;
              b.disabled = true;
              b.className = 'btn';
              b.textContent = '今日の練習に入っています';
            } }, '今日の練習に入れる'),
        ),
      ),
    );
  }

  // ---------- Dialogues (reading aloud / role-play) ----------

  const currentDialogue = () => dialogues.find((d) => d.id === dlg.id) || null;
  const isMine = (d, i) => d.lines[i].speaker === d.me;
  const isHiddenMine = (d, i) => settings.dlgHideMine && isMine(d, i) && !dlg.revealed.has(i);

  // Must be called synchronously from a tap for the first line: play() happens before any await.
  async function playDialogueLine(d, i) {
    const line = d.lines[i];
    const seq = playSeq;
    if (hasOwn(dialogueManifest, line.key)) {
      const url = `audio/dialogues/${encodeURIComponent(line.key)}.mp3?v=${encodeURIComponent(dialogueManifest[line.key].hash)}`;
      const ok = await playMedia(url, settings.speed);
      if (ok || seq !== playSeq) return ok;
      toast('音声ファイルを再生できなかったため、ブラウザの読み上げで再生します。');
    }
    primePlayer();
    return speak(line.en, settings.speed);
  }

  // One sentence of a line. Must be called synchronously from a tap. index starts at 0.
  async function playDialogueSentence(d, i, index) {
    const line = d.lines[i];
    const sentences = sentencesOf(line.en);
    const text = sentences[index];
    if (!text) return false;
    const seq = playSeq;
    if (hasSentenceAudio(dialogueManifest, line.key, sentences.length)) {
      const key = sentenceKey(line.key, index + 1);
      const url = `audio/dialogues/${encodeURIComponent(key)}.mp3?v=${encodeURIComponent(dialogueManifest[key].hash)}`;
      const ok = await playMedia(url, settings.speed);
      if (ok || seq !== playSeq) return ok;
    }
    primePlayer();
    return speak(text, settings.speed);
  }

  function setDialogueState(phase, current) {
    dlg.phase = phase;
    dlg.current = current;
    for (const li of document.querySelectorAll('#dialogue-body .line')) {
      const i = Number(li.dataset.index);
      li.classList.toggle('is-current', i === current);
    }
    renderDialogueBar();
    if (current >= 0) {
      const el = document.querySelector(`#dialogue-body .line[data-index="${current}"]`);
      if (el) el.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }

  // Play from line `from` to the end. With "hide my lines" on, it stops at each of my hidden lines.
  async function runDialogue(from) {
    const d = currentDialogue();
    if (!d) return;
    stopPlayback();
    const seq = playSeq;
    for (let i = from; i < d.lines.length; i++) {
      if (isHiddenMine(d, i)) {
        setDialogueState('waiting', i);
        return;
      }
      setDialogueState('playing', i);
      await playDialogueLine(d, i);
      if (seq !== playSeq) return;
      await new Promise((r) => setTimeout(r, 350)); // short pause between speakers
      if (seq !== playSeq) return;
    }
    setDialogueState('idle', -1);
  }

  function playSingleLine(i) {
    const d = currentDialogue();
    if (!d) return;
    stopPlayback();
    const seq = playSeq;
    setDialogueState('single', i);
    playDialogueLine(d, i).then(() => {
      if (seq === playSeq) setDialogueState('idle', -1);
    });
  }

  function playSingleSentence(i, index) {
    const d = currentDialogue();
    if (!d) return;
    stopPlayback();
    const seq = playSeq;
    setDialogueState('single', i);
    playDialogueSentence(d, i, index).then(() => {
      if (seq === playSeq) setDialogueState('idle', -1);
    });
  }

  function revealMyLine() {
    const d = currentDialogue();
    const i = dlg.current;
    if (!d || i < 0) return;
    dlg.revealed.add(i);
    replaceLine(d, i);
    stopPlayback();
    const seq = playSeq;
    setDialogueState('revealed', i);
    playDialogueLine(d, i).then(() => {
      if (seq === playSeq) renderDialogueBar();
    });
  }

  function stopDialogue() {
    stopPlayback();
    setDialogueState('idle', -1);
  }

  function renderLine(d, i) {
    const line = d.lines[i];
    const mine = isMine(d, i);
    const hidden = isHiddenMine(d, i);
    const sentences = hidden ? [] : sentencesOf(line.en);
    let en;
    if (hidden) {
      en = h('button', { type: 'button', class: 'line-hidden', onclick: () => { dlg.revealed.add(i); replaceLine(d, i); } }, '英語を見る');
    } else if (sentences.length) {
      // Two or more sentences: one row each, with a button that plays just that sentence.
      en = h('div', { class: 'line-en line-sentences' },
        sentences.map((text, n) =>
          h('div', { class: 'sentence' },
            h('button', { type: 'button', class: 'sentence-play', 'aria-label': `${i + 1}行目の${n + 1}文目を聞く`, onclick: () => playSingleSentence(i, n) }, icon('play')),
            h('span', { lang: 'en' }, text),
          ),
        ),
      );
    } else {
      en = h('p', { class: 'line-en', lang: 'en' }, line.en);
    }
    return h('li', { class: `line ${mine ? 'line-me' : 'line-partner'}${i === dlg.current ? ' is-current' : ''}`, 'data-index': i },
      h('div', { class: 'line-head' },
        h('span', { class: 'line-speaker' }, line.speaker),
        h('button', { type: 'button', class: 'line-play', 'aria-label': `${i + 1}行目を聞く`, onclick: () => playSingleLine(i) }, icon('play')),
      ),
      en,
      settings.dlgShowJa && line.ja ? h('p', { class: 'line-ja' }, line.ja) : null,
      // Hidden lines keep their sound notes hidden too: the notes give the English away.
      settings.dlgShowSounds && !hidden && line.sounds.length
        ? h('div', { class: 'line-sounds' }, h('span', { class: 'line-sounds-label' }, '英音法'), soundList(line.sounds))
        : null,
    );
  }

  function replaceLine(d, i) {
    const old = document.querySelector(`#dialogue-body .line[data-index="${i}"]`);
    if (old) old.replaceWith(renderLine(d, i));
  }

  function toggleOption(label, key) {
    const input = h('input', { type: 'checkbox' });
    input.checked = settings[key];
    input.addEventListener('change', () => {
      settings[key] = input.checked;
      saveSettings();
      if (key === 'dlgHideMine') dlg.revealed.clear();
      stopDialogue();
      renderDialogues();
    });
    return h('label', { class: 'chip' }, input, label);
  }

  // ---------- Prompt for practising a dialogue by voice with an AI ----------

  // Who the AI plays, by speaker name in dialogues.json. Other names are passed on as they are.
  const PARTNER_ROLES = {
    先生: 'my English teacher in an online English lesson',
    お客さん: 'a client from overseas who wants to buy a house in Kagawa, Japan',
  };

  function dialoguePrompt(d) {
    const partners = [...new Set(d.lines.map((l) => l.speaker).filter((sp) => sp !== d.me))];
    const role = partners.map((sp) => PARTNER_ROLES[sp] || sp).join(' / ');
    const label = (sp) => (sp === d.me ? 'ME' : partners.length > 1 ? `YOU (${sp})` : 'YOU');
    const starts = d.lines[0].speaker === d.me
      ? 'I will say the first line. Wait for me.'
      : 'You say the first line. Start now.';
    return [
      "Let's practice an English conversation by voice. I'm a real estate agent in Takamatsu, Japan, and I'm practicing English for work.",
      '',
      `Scene: ${d.title}`,
      `You play: ${role}.`,
      'I play: Yoshimoto, a real estate agent.',
      '',
      'Rules:',
      '- Say only your own lines, one at a time, and then wait for me to speak.',
      '- Follow the script below. If I say something a little different that still makes sense, answer naturally and keep going.',
      '- Speak clearly at a natural speed, a little slower than with a native speaker.',
      "- Don't correct me during the role-play.",
      '- When the script ends, give me feedback in Japanese: up to 3 places where my English was wrong or unnatural, each with a better way to say it.',
      '- If I say "もう一回", start again from the first line.',
      `- ${starts}`,
      '',
      'Script:',
      ...d.lines.map((l) => `${label(l.speaker)}: ${l.en}`),
    ].join('\n');
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function promptBox(d) {
    const text = dialoguePrompt(d);
    const area = h('textarea', { class: 'prompt-text', readonly: true, rows: 8, lang: 'en', 'aria-label': 'AIに貼り付けるプロンプト' });
    area.value = text;
    return h('details', { class: 'prompt-box' },
      h('summary', null, 'AIと音声で練習する'),
      h('p', { class: 'hint' }, 'コピーして、音声で話せるAI（Claude や ChatGPT の音声モード）に貼り付けます。AIが相手役になり、最後に日本語で直すところを教えてくれます。'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: async () => {
        if (await copyText(text)) toast('プロンプトをコピーしました。AIに貼り付けてください。');
        else {
          area.focus();
          area.select();
          toast('コピーできなかったので、下の文を選んでいます。長押しでコピーしてください。');
        }
      } }, 'プロンプトをコピー'),
      area,
    );
  }

  function renderDialogues() {
    const notice = $('#dialogue-notice');
    const messages = [dialogueError, ...dialogueWarnings].filter(Boolean);
    notice.replaceChildren(...messages.map((m) => h('p', null, m)));
    notice.hidden = !messages.length;

    const body = $('#dialogue-body');
    const d = currentDialogue();
    if (!d) {
      dlg.id = null;
      const panel = h('section', { class: 'panel' }, h('h2', null, '会話の台本'));
      if (!dialogues.length) {
        panel.append(h('p', null, '台本がありません。dialogues.json に会話を足してください。'));
      } else {
        panel.append(h('p', { class: 'hint' }, '選ぶと、1行ずつ聞いたり、通して聞きながら音読したりできます。'));
        panel.append(
          h('ul', { class: 'dialogue-list' },
            dialogues.map((item) =>
              h('li', null,
                h('button', { type: 'button', class: 'dialogue-item', onclick: () => openDialogue(item.id) },
                  h('span', { class: 'dialogue-title' }, item.title),
                  h('span', { class: 'dialogue-meta' }, `${item.lines.length}行・自分：${item.me || '未設定'}`),
                ),
              ),
            ),
          ),
        );
      }
      body.replaceChildren(panel);
      renderDialogueBar();
      return;
    }

    body.replaceChildren(
      h('div', { class: 'dialogue-head' },
        h('button', { type: 'button', class: 'btn btn-back', onclick: closeDialogue }, '← 一覧'),
        h('h2', null, d.title),
      ),
      h('div', { class: 'dialogue-options' },
        toggleOption('日本語を表示', 'dlgShowJa'),
        toggleOption('英音法を表示', 'dlgShowSounds'),
        toggleOption('自分のセリフを隠す', 'dlgHideMine'),
        speedToggle(),
      ),
      promptBox(d),
      h('ol', { class: 'script' }, d.lines.map((_, i) => renderLine(d, i))),
    );
    renderDialogueBar();
  }

  function renderDialogueBar() {
    const bar = $('#dialogue-bar');
    const d = currentDialogue();
    if (!d) {
      bar.replaceChildren();
      return;
    }
    const items = [];
    if (dlg.phase === 'waiting') {
      items.push(
        h('p', { class: 'status-line' }, 'あなたの番です。英語で言ってから「答えを見る」を押してください'),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', onclick: stopDialogue }, '止める'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: revealMyLine }, '答えを見る'),
        ),
      );
    } else if (dlg.phase === 'revealed') {
      const last = dlg.current >= d.lines.length - 1;
      items.push(
        h('p', { class: 'status-line' }, 'お手本を聞いて、もう一度言ってみましょう'),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', onclick: () => playSingleLineKeepingTurn(dlg.current) }, icon('play'), 'もう一度'),
          last
            ? h('button', { type: 'button', class: 'btn btn-primary', onclick: stopDialogue }, '終わる')
            : h('button', { type: 'button', class: 'btn btn-primary', onclick: () => runDialogue(dlg.current + 1) }, '次へ'),
        ),
      );
    } else if (dlg.phase === 'playing' || dlg.phase === 'single') {
      items.push(h('button', { type: 'button', class: 'btn btn-primary', onclick: stopDialogue }, icon('stop'), '止める'));
    } else {
      items.push(
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => runDialogue(0) }, icon('play'),
          settings.dlgHideMine ? '最初から始める（自分の番で止まる）' : '最初から通して聞く'),
      );
    }
    bar.replaceChildren(...items);
  }

  // Replay my revealed line without leaving my turn.
  function playSingleLineKeepingTurn(i) {
    const d = currentDialogue();
    if (!d) return;
    stopPlayback();
    playDialogueLine(d, i);
  }

  function openDialogue(id) {
    stopPlayback();
    dlg.id = id;
    dlg.phase = 'idle';
    dlg.current = -1;
    dlg.revealed.clear();
    renderDialogues();
    window.scrollTo(0, 0);
  }

  function closeDialogue() {
    stopPlayback();
    dlg.id = null;
    dlg.phase = 'idle';
    dlg.current = -1;
    renderDialogues();
    window.scrollTo(0, 0);
  }

  // ---------- Rendering: settings ----------

  function renderVoiceSelect() {
    const select = $('#voice-select');
    const voices = usableVoices();
    if (!voices.length) {
      select.replaceChildren(h('option', { value: '' }, '使える英語の声がありません'));
      select.disabled = true;
      $('#btn-voice-test').disabled = true;
      return;
    }
    select.disabled = false;
    $('#btn-voice-test').disabled = false;
    const options = [h('option', { value: '' }, `自動（${voices[0].name}）`)];
    for (const v of voices) options.push(h('option', { value: v.voiceURI }, v.name));
    select.replaceChildren(...options);
    select.value = voices.some((v) => v.voiceURI === settings.voiceURI) ? settings.voiceURI : '';
  }

  function onVoiceChange(e) {
    settings.voiceURI = e.target.value;
    saveSettings();
    voice = pickVoice();
    renderSettings();
  }

  function testVoice() {
    stopPlayback();
    speak("What's your budget for this purchase?", settings.speed);
  }

  function renderSettings() {
    $('#new-per-day').value = String(settings.newPerDay);
    renderVoiceSelect();
    const withAudio = cards.filter((c) => hasOwn(manifest, c.id)).length;
    let recText = '使えます';
    if (!window.isSecureContext) recText = '使えません（https か localhost で開いてください）';
    else if (!rec.supported) recText = '使えません（このブラウザは録音に対応していません）';
    else if (rec.denied || rec.failed) recText = '使えません（マイクが許可されていないか、見つかりません）';
    const speechText = !('speechSynthesis' in window) ? '使えません' : voice ? voice.name : '既定の英語の声';
    const items = [
      ['カード', loaded ? `${cards.length}枚（言う ${cards.filter((c) => c.type === 'speak').length}・聞く ${cards.filter((c) => c.type === 'listen').length}）` : '–'],
      ['音声ファイル', loaded ? `${withAudio}枚（ないカードは読み上げ機能で再生）` : '–'],
      ['読み上げの声', speechText],
      ['録音', recText],
      ['記録の保存', storageOk ? 'このブラウザに保存しています' : '保存できません'],
    ];
    $('#env-info').replaceChildren(...items.flatMap(([dt, dd]) => [h('dt', null, dt), h('dd', null, dd)]));
  }

  function onNewPerDayChange(e) {
    const n = Math.trunc(Number(e.target.value));
    settings.newPerDay = Number.isFinite(n) ? Math.min(MAX_NEW_PER_DAY, Math.max(0, n)) : DEFAULT_SETTINGS.newPerDay;
    e.target.value = String(settings.newPerDay);
    saveSettings();
    if (!state.session) renderPractice();
    renderStats();
    toast(`新しいカードは1日${settings.newPerDay}枚までにしました。`);
  }

  // ---------- Export / import ----------

  function exportRecords() {
    const data = {
      app: 'eikaiwa-phrases',
      version: 1,
      exportedAt: new Date().toISOString(),
      records,
      streak,
      daily: getDaily(),
    };
    const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: `eikaiwa-records-${todayStr().replace(/-/g, '')}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    toast('記録を書き出しました。');
  }

  function isNewer(a, b) {
    const al = a.last || '';
    const bl = b.last || '';
    if (al !== bl) return al > bl;
    return a.count > b.count;
  }

  async function importRecords(file) {
    let data;
    try {
      data = JSON.parse((await file.text()).replace(/^﻿/, ''));
    } catch {
      toast('ファイルを読めませんでした。このアプリで書き出した JSON ファイルを選んでください。');
      return;
    }
    const incoming = isPlainObject(data) && isPlainObject(data.records) ? data.records : data;
    if (!isPlainObject(incoming)) {
      toast('読み込める記録が見つかりませんでした。');
      return;
    }
    const entries = Object.entries(incoming).filter(([id, r]) => ID_RE.test(id) && isPlainObject(r) && 'box' in r && typeof r.due === 'string' && DATE_RE.test(r.due));
    if (!entries.length) {
      toast('読み込める記録が見つかりませんでした。');
      return;
    }
    if (!confirm(`${entries.length}枚分の記録を読み込みます。カードごとに、新しいほうの記録を残します。よろしいですか？`)) return;

    let updated = 0;
    for (const [id, raw] of entries) {
      const incomingRecord = cleanRecord(raw);
      const current = getRecord(id);
      if (!current || isNewer(incomingRecord, current)) {
        records[id] = incomingRecord;
        updated++;
      }
    }
    const s = isPlainObject(data) ? cleanStreak(data.streak) : { last: null, days: 0 };
    if (s.last && (!streak.last || s.last > streak.last || (s.last === streak.last && s.days > streak.days))) streak = s;
    if (isPlainObject(data) && isPlainObject(data.daily) && data.daily.date === todayStr() && Array.isArray(data.daily.newIds)) {
      const d = getDaily();
      for (const id of data.daily.newIds) if (typeof id === 'string' && !d.newIds.includes(id)) d.newIds.push(id);
    }
    saveJSON(KEYS.records, records);
    saveJSON(KEYS.streak, streak);
    saveJSON(KEYS.daily, getDaily());

    stopPlayback();
    discardRecording();
    state.session = null;
    state.revealed = false;
    renderPractice();
    renderStats();
    renderSettings();
    toast(`${updated}枚分の記録を更新しました。`);
  }

  // ---------- Views ----------

  function showView(view) {
    if (view === state.view) return;
    state.view = view;
    for (const t of document.querySelectorAll('.tab')) {
      if (t.dataset.view === view) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    }
    for (const name of ['practice', 'dialogues', 'list', 'settings']) $(`#view-${name}`).hidden = name !== view;
    stopPlayback();
    cancelRecording();
    dlg.phase = 'idle';
    dlg.current = -1;
    if (view === 'practice') renderPractice();
    if (view === 'dialogues') renderDialogues();
    if (view === 'list') renderList();
    if (view === 'settings') renderSettings();
    window.scrollTo(0, 0);
  }

  function showLoadError(err) {
    const box = $('#load-error');
    if (err instanceof LoadError) {
      box.replaceChildren(
        h('h2', null, err.title),
        err.detail ? h('p', null, err.detail) : null,
        err.snippet ? h('pre', null, err.snippet) : null,
        err.hint ? h('p', null, err.hint) : null,
      );
    } else {
      box.replaceChildren(h('h2', null, '読み込み中に問題が起きました'), h('p', null, String((err && err.message) || err)));
    }
    box.hidden = false;
    $('#filter').hidden = true;
  }

  function showWarnings(list) {
    const box = $('#card-warnings');
    if (!list.length) {
      box.hidden = true;
      return;
    }
    box.querySelector('summary').textContent = `cards.json に直したほうがよいところが ${list.length} 件あります`;
    box.querySelector('ul').replaceChildren(...list.map((w) => h('li', null, w)));
    box.hidden = false;
  }

  function onKeyDown(e) {
    if (state.view !== 'practice' || e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target;
    if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]')) return;
    const onControl = target instanceof Element && target.closest('button, summary, a');
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

    if (!state.session) {
      if ((key === 'Enter' || key === ' ') && !onControl && $('#btn-start')) {
        e.preventDefault();
        startSession();
      }
      return;
    }
    const card = currentCard();
    if (!card) return;
    if (key === ' ' || key === 'Enter') {
      if (onControl || state.revealed) return;
      e.preventDefault();
      reveal();
    } else if (key === 'p') {
      if (card.type === 'speak' && !state.revealed) return;
      e.preventDefault();
      playCardModel(card);
    } else if (key === 'r') {
      if (!state.revealed || !micAvailable()) return;
      e.preventDefault();
      onRecClick();
    } else if (state.revealed && ['1', '2', '3'].includes(key)) {
      const map = card.type === 'listen' ? { 1: 'again', 2: 'good' } : { 1: 'again', 2: 'unsure', 3: 'good' };
      if (map[key]) {
        e.preventDefault();
        grade(map[key]);
      }
    }
  }

  // ---------- Password gate ----------
  // A lock on the screen only: cards.json and the mp3 files stay readable by URL.
  // auth.json is written at deploy time from the APP_PASSWORD secret (scripts/make-auth.mjs).

  async function loadAuth() {
    try {
      const res = await fetch('auth.json', { cache: 'no-cache' });
      if (!res.ok) return null;
      const a = await res.json();
      if (isPlainObject(a) && typeof a.hash === 'string' && typeof a.salt === 'string' && Number.isInteger(a.iterations) && a.iterations > 0) return a;
    } catch {
      // no auth.json: no password
    }
    return null;
  }

  async function passwordHash(password, salt, iterations) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', enc.encode(password.trim().normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations }, key, 256);
    return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function ensureUnlocked() {
    const auth = await loadAuth();
    if (!auth) return;
    try {
      if (localStorage.getItem(KEYS.unlock) === auth.hash) return;
    } catch {
      // storage unavailable: ask every time
    }

    const gate = $('#gate');
    const form = $('#gate-form');
    const input = $('#gate-input');
    const msg = $('#gate-msg');
    const btn = $('#gate-btn');
    document.body.classList.add('locked');
    gate.hidden = false;
    input.focus();

    if (!(window.crypto && crypto.subtle)) {
      msg.textContent = 'このブラウザでは確かめられません。https のページを開いてください。';
      btn.disabled = true;
      return new Promise(() => {});
    }

    await new Promise((resolve) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        btn.disabled = true;
        msg.textContent = '';
        let hash = null;
        try {
          hash = await passwordHash(input.value, auth.salt, auth.iterations);
        } catch {
          // treated as a wrong password below
        }
        btn.disabled = false;
        if (hash !== auth.hash) {
          msg.textContent = 'パスワードが違います。';
          input.select();
          return;
        }
        try { localStorage.setItem(KEYS.unlock, hash); } catch { /* ask again next time */ }
        input.value = '';
        gate.hidden = true;
        document.body.classList.remove('locked');
        resolve();
      });
    });
  }

  // ---------- Start-up ----------

  async function initMicPermission() {
    if (!rec.supported || !navigator.permissions || !navigator.permissions.query) return;
    try {
      const status = await navigator.permissions.query({ name: 'microphone' });
      const apply = () => {
        rec.denied = status.state === 'denied';
        if (!rec.denied) rec.failed = false;
        if (state.view === 'practice' && state.revealed) renderPractice();
        if (state.view === 'settings') renderSettings();
      };
      rec.denied = status.state === 'denied';
      status.onchange = apply;
    } catch {
      // Safari < 16 does not know "microphone"; the button stays and errors are handled on tap.
    }
  }

  function initSpeech() {
    if (!('speechSynthesis' in window)) return;
    voice = pickVoice();
    const onVoices = () => {
      voice = pickVoice();
      if (state.view === 'settings') renderSettings();
    };
    if (typeof speechSynthesis.addEventListener === 'function') speechSynthesis.addEventListener('voiceschanged', onVoices);
    else speechSynthesis.onvoiceschanged = onVoices;
  }

  function bindUI() {
    for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', () => showView(t.dataset.view));
    $('#search').addEventListener('input', renderList);
    $('#new-per-day').addEventListener('change', onNewPerDayChange);
    $('#voice-select').addEventListener('change', onVoiceChange);
    $('#btn-voice-test').addEventListener('click', testVoice);
    $('#btn-export').addEventListener('click', exportRecords);
    $('#btn-import').addEventListener('click', () => $('#import-file').click());
    $('#import-file').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (file) importRecords(file);
    });
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopPlayback();
        cancelRecording();
        if (dlg.phase === 'playing' || dlg.phase === 'single') {
          dlg.phase = 'idle';
          dlg.current = -1;
          if (state.view === 'dialogues') renderDialogues();
        }
        return;
      }
      // Coming back on another day: start from today's plan.
      if (state.session && state.session.date !== todayStr()) {
        state.session = null;
        state.revealed = false;
        renderPractice();
      }
      renderStats();
    });
  }

  async function init() {
    await ensureUnlocked();
    checkStorage();
    const storedRecords = loadJSON(KEYS.records, {});
    records = isPlainObject(storedRecords) ? storedRecords : {};
    settings = cleanSettings(loadJSON(KEYS.settings, null));
    daily = loadJSON(KEYS.daily, null);
    streak = cleanStreak(loadJSON(KEYS.streak, null));

    bindUI();
    initSpeech();
    initMicPermission();
    renderStats();

    // Never rejects; applied whether or not cards.json loads.
    Promise.all([loadDialogues(), loadDialogueManifest()]).then(([result, m]) => {
      dialogues = result.list;
      dialogueWarnings = result.warnings;
      dialogueError = result.error;
      dialogueManifest = m;
      if (state.view === 'dialogues') renderDialogues();
    });

    try {
      const [{ cards: list, warnings }, m] = await Promise.all([loadCards(), loadManifest()]);
      cards = list;
      cardById = new Map(cards.map((c) => [c.id, c]));
      manifest = m;
      loaded = true;
      showWarnings(warnings);
    } catch (err) {
      showLoadError(err);
      renderSettings();
      return;
    }

    renderFilter();
    renderPractice();
    renderStats();
  }

  init();
})();
