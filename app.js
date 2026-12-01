(() => {
  'use strict';

  // ---------- Constants ----------

  // The list shows scenes in this order. The two for getting unstuck come first.
  const SCENES = [
    ['repair', 'わからないとき'],
    ['stuck', '返答に困ったとき'],
    ['intro', '自己紹介'],
    ['smalltalk', '雑談'],
    ['hearing', 'ヒアリング'],
    ['flow', '購入の流れ'],
    ['costs', '費用'],
    ['risks', 'リスク'],
    ['closing', 'クロージング'],
  ];
  const SCENE_LABEL = Object.fromEntries(SCENES);
  const TYPE_LABEL = { speak: '自分が言う', listen: '相手が言う' };

  const KEYS = {
    settings: 'eikaiwa.settings',
    unlock: 'eikaiwa.unlock',
    srs: 'eikaiwa.srs',
  };
  const DEFAULT_SETTINGS = { speed: 1, voiceURI: '', dlgShowJa: true, dlgHideMine: false, monoHide: false };
  // Playback speeds offered for the model audio.
  const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75];

  // Shown above the list of conversations. Change the two sentences here.
  const GOAL = {
    ja: '海外投資家向けに、岡山や香川の土地を販売できるようになる英語力を身につける。',
    en: 'My goal is to build the English skills I need to sell land in Okayama and Kagawa to overseas investors.',
  };

  // Same rule as scripts/generate-audio.mjs: the id becomes a file name.
  const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
  // A key in an audio manifest: a card id or dialogue line key, or <key>.s<n> for its n-th sentence,
  // <card id>.c<n> for the example of its n-th chunk, <dialogue id>.w<n> / .x<n> for its n-th word / that word's example.
  const AUDIO_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[scwx][1-9][0-9]*)?$/;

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

  // Same two functions as in scripts/generate-audio.mjs. n is the entry's place in the JSON file, from 1.
  const extraKey = (id, kind, n) => `${id}.${kind}${n}`;
  // What is read aloud for a word or an example: the placeholders "~" and "..." are left out.
  function speechText(text) {
    return text.replace(/[~〜～…]|\.{3}/g, ' ').replace(/\s+/g, ' ').trim();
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
  let manifest = {};
  let settings = { ...DEFAULT_SETTINGS };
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
    closedGroups: new Set(), // names of groups folded in the list, for this visit only
    openIds: { dialogue: null, monologue: null }, // the script left open on each of the two tabs
  };

  const state = {
    view: 'dialogues',
    status: '',
  };

  function cleanSettings(s) {
    const out = { ...DEFAULT_SETTINGS };
    if (!isPlainObject(s)) return out;
    if (SPEEDS.includes(s.speed)) out.speed = s.speed;
    if (typeof s.voiceURI === 'string') out.voiceURI = s.voiceURI;
    if (typeof s.dlgShowJa === 'boolean') out.dlgShowJa = s.dlgShowJa;
    if (typeof s.dlgHideMine === 'boolean') out.dlgHideMine = s.dlgHideMine;
    if (typeof s.monoHide === 'boolean') out.monoHide = s.monoHide;
    return out;
  }

  function saveSettings() {
    saveJSON(KEYS.settings, settings);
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
        chunks: Array.isArray(raw.chunks)
          ? raw.chunks.map((c, k) => {
            const chunk = cleanChunk(c);
            return chunk && { ...chunk, exKey: extraKey(id, 'c', k + 1) };
          }).filter(Boolean)
          : [],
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
        // grammar (notes on grammar and wording) is optional: a line without it just shows none.
        lines.push({ speaker, en, ja: str(l.ja), grammar: cleanSounds(l.grammar).list, sounds: sounds.list, key: `${id}-${j + 1}` });
      });
      if (badSounds.length) warnings.push(`${where}（${id}）の${badSounds.join('・')}行目：sounds は文字列の配列（[ "…", "…" ]）にしてください。`);
      if (noSounds.length) warnings.push(`${where}（${id}）の${noSounds.join('・')}行目：英音法の説明（sounds）がありません。`);
      if (!lines.length) {
        warnings.push(`${where}（${id}）：セリフがないため、読み飛ばしました。`);
        return;
      }
      // words: words from this dialogue to learn by heart. Optional.
      const words = [];
      if (raw.words != null && !Array.isArray(raw.words)) warnings.push(`${where}（${id}）：words は [ ] の配列にしてください。`);
      (Array.isArray(raw.words) ? raw.words : []).forEach((w, k) => {
        const wen = isPlainObject(w) ? str(w.en) : '';
        const wja = isPlainObject(w) ? str(w.ja) : '';
        if (!wen || !wja) {
          warnings.push(`${where}（${id}）の単語${k + 1}つ目：en か ja が空のため、読み飛ばしました。`);
          return;
        }
        words.push({ en: wen, ja: wja, ex: str(w.ex), exJa: str(w.exJa), key: `w:${norm(wen)}`, enKey: extraKey(id, 'w', k + 1), exKey: extraKey(id, 'x', k + 1) });
      });
      seen.add(id);
      // kind "monologue": a script I recite alone (独り言). It is listed on its own tab; everything else is a dialogue.
      const kind = str(raw.kind) === 'monologue' ? 'monologue' : 'dialogue';
      list.push({ id, kind, group: str(raw.group), title: str(raw.title) || id, me, lines, words });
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

  // A word, or an example sentence: its mp3 when the manifest (list) has one, the browser's voice otherwise.
  // Must be called synchronously from a tap.
  async function playExtra(list, folder, key, text) {
    stopPlayback();
    const seq = playSeq;
    if (hasOwn(list, key)) {
      const ok = await playMedia(`${folder}${encodeURIComponent(key)}.mp3?v=${encodeURIComponent(list[key].hash)}`, settings.speed);
      if (ok || seq !== playSeq) return ok;
    }
    primePlayer();
    return speak(speechText(text), settings.speed);
  }

  // Sentences that can be heard one at a time. Text with a single sentence has none.
  function sentencesOf(text) {
    const list = splitSentences(text);
    return list.length >= 2 ? list : [];
  }

  // The per-sentence mp3s are used only when the manifest has exactly one for each sentence found here.
  // Otherwise the two sides disagree about where the sentences end, and the browser's voice reads the text.
  function hasSentenceAudio(list, key, count) {
    for (let n = 1; n <= count; n++) if (!hasOwn(list, sentenceKey(key, n))) return false;
    return !hasOwn(list, sentenceKey(key, count + 1));
  }

  function setStatus(text) {
    state.status = text;
    const el = document.getElementById('status-line');
    if (el) el.textContent = text;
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
            h('button', { type: 'button', class: 'sentence-play', 'aria-label': '例文を聞く', onclick: () => playExtra(manifest, 'audio/', c.exKey, c.ex) }, icon('play')),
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

  function speedToggle() {
    const group = h('div', { class: 'speed', role: 'group', 'aria-label': 'お手本の速さ' });
    for (const v of SPEEDS) {
      group.append(h('button', { type: 'button', 'data-speed': v, 'aria-pressed': String(settings.speed === v), onclick: () => setSpeed(v) }, `${v}×`));
    }
    return group;
  }

  function setSpeed(v) {
    settings.speed = v;
    saveSettings();
    // The clip that is playing now changes speed too, not only the next one.
    player.defaultPlaybackRate = v;
    player.playbackRate = v;
    for (const b of document.querySelectorAll('.speed button')) b.setAttribute('aria-pressed', String(Number(b.dataset.speed) === v));
  }

  // ---------- Rendering: list ----------

  function renderList() {
    const body = $('#list-body');
    body.replaceChildren();
    if (!loaded) return;

    const q = norm($('#search').value.trim());
    const match = (c) => !q || norm(c.ja).includes(q) || norm(c.en).includes(q) || norm(c.alt).includes(q);
    let shown = 0;
    for (const scene of sceneOrder()) {
      const list = cards.filter((c) => c.scene === scene && match(c));
      if (!list.length) continue;
      shown += list.length;
      body.append(
        h('section', { class: 'scene-group' },
          h('h2', null, sceneLabel(scene), h('small', null, `${list.length}個`)),
          h('ul', { class: 'card-list' }, list.map(listItem)),
        ),
      );
    }
    if (!shown) body.append(h('p', { class: 'empty' }, cards.length ? '見つかりませんでした。' : 'フレーズがありません。'));
  }

  function listItem(card) {
    const items = detailItems(card);
    return h('li', null,
      h('details', { class: 'card-row' },
        h('summary', null,
          h('span', { class: 'row-ja' }, card.ja),
          h('span', { class: 'row-badges' },
            h('span', { class: `badge badge-type-${card.type}` }, TYPE_LABEL[card.type]),
            isAdded(card) ? h('span', { class: 'badge badge-review' }, '復習中') : null,
          ),
          h('span', { class: 'row-en', lang: 'en' }, card.en),
        ),
        h('div', { class: 'row-detail' },
          dlOf(items),
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn', onclick: () => playCardModel(card) }, icon('play'), 'お手本を聞く'),
            reviewToggle(card),
          ),
        ),
      ),
    );
  }

  function reviewToggle(card) {
    const on = isAdded(card);
    return h('button', { type: 'button', class: `btn${on ? '' : ' btn-primary'}`, 'aria-pressed': String(on), onclick: (e) => {
      setAdded(card, !on);
      toast(on ? '復習から外しました。' : '復習に追加しました。「復習」タブに出ます。');
      const li = e.currentTarget.closest('li');
      const fresh = listItem(card);
      fresh.querySelector('details').open = true;
      li.replaceWith(fresh);
    } }, on ? '復習から外す' : '＋ 復習に追加');
  }

  // ---------- Dialogues (reading aloud / role-play) ----------

  // The 会話 tab and the 独り言 tab share this view. 独り言 lists the scripts with kind "monologue":
  // a passage of about a minute on one topic (お題), which I recite from memory. Every line is mine, and a line is one paragraph.
  const isScriptView = (view) => view === 'dialogues' || view === 'monologues';
  const kindOfView = (view) => (view === 'monologues' ? 'monologue' : 'dialogue');
  const isMono = () => state.view === 'monologues';
  const shownDialogues = () => dialogues.filter((d) => d.kind === kindOfView(state.view));
  // The setting that hides my lines: each tab has its own.
  const hideKey = () => (isMono() ? 'monoHide' : 'dlgHideMine');
  // How long a passage is, for the list: the number of words, and the minutes it takes to say at a learner's pace.
  const WORDS_PER_MINUTE = 120;
  function passageLength(d) {
    const words = d.lines.reduce((n, l) => n + l.en.split(/\s+/).filter(Boolean).length, 0);
    const half = Math.max(1, Math.round((words / WORDS_PER_MINUTE) * 2));
    const time = half === 1 ? '30秒' : half % 2 ? `${(half - 1) / 2 ? `${(half - 1) / 2}分` : ''}30秒` : `${half / 2}分`;
    return `${words}語・読むと約${time}`;
  }

  const currentDialogue = () => shownDialogues().find((d) => d.id === dlg.id) || null;
  // "group title" for places that show one dialogue on its own (the header and the AI prompt).
  const fullTitle = (d) => (d.group ? `${d.group} ${d.title}` : d.title);

  // Dialogues in file order, gathered by group. A group sits where its first dialogue is.
  // Dialogues without a group each stand alone, in their own place.
  function dialogueGroups() {
    const out = [];
    const byName = new Map();
    for (const d of shownDialogues()) {
      if (!d.group) {
        out.push({ name: '', items: [d] });
      } else if (byName.has(d.group)) {
        byName.get(d.group).items.push(d);
      } else {
        const g = { name: d.group, items: [d] };
        byName.set(d.group, g);
        out.push(g);
      }
    }
    return out;
  }
  const isMine = (d, i) => d.lines[i].speaker === d.me;
  const isHiddenMine = (d, i) => settings[hideKey()] && isMine(d, i) && !dlg.revealed.has(i);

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

  // Play from line `from` to the end. With "hide my lines" on, it stops at each of my hidden lines,
  // unless `through` is true: then every line is played without a stop, and hidden lines stay hidden.
  async function runDialogue(from, through = false) {
    const d = currentDialogue();
    if (!d) return;
    stopPlayback();
    const seq = playSeq;
    for (let i = from; i < d.lines.length; i++) {
      if (!through && isHiddenMine(d, i)) {
        setDialogueState('waiting', i);
        return;
      }
      setDialogueState('playing', i);
      await playDialogueLine(d, i);
      if (seq !== playSeq) return;
      await new Promise((r) => setTimeout(r, 350 / settings.speed)); // short pause between speakers, shorter when faster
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
    } else if (sentences.length && d.kind === 'monologue') {
      // 独り言 is a passage: the sentences run on as one paragraph, and a press on a sentence plays just that one.
      en = h('p', { class: 'line-en passage', lang: 'en' },
        sentences.flatMap((text, n) => [
          n ? ' ' : null,
          h('span', {
            class: 'passage-sentence',
            role: 'button',
            tabindex: '0',
            onclick: () => playSingleSentence(i, n),
            onkeydown: (e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              playSingleSentence(i, n);
            },
          }, text),
        ]),
      );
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
    // 独り言: every line is a paragraph of mine, so it runs the full width and shows its place instead of the speaker.
    const side = d.kind === 'monologue' ? 'line-mono' : mine ? 'line-me' : 'line-partner';
    return h('li', { class: `line ${side}${i === dlg.current ? ' is-current' : ''}`, 'data-index': i },
      h('div', { class: 'line-head' },
        h('span', { class: 'line-speaker' }, d.kind === 'monologue' ? `${i + 1} / ${d.lines.length}` : line.speaker),
        h('button', { type: 'button', class: 'line-play', 'aria-label': `${i + 1}行目を聞く`, onclick: () => playSingleLine(i) }, icon('play')),
      ),
      en,
      // "英語だけ": no translation and no notes, so the script is easy to read aloud.
      settings.dlgShowJa && line.ja ? h('p', { class: 'line-ja' }, line.ja) : null,
      settings.dlgShowJa ? lineNotes(line, hidden) : null,
    );
  }

  // Notes on grammar and on sounds, folded away under the line until asked for, so the script stays easy to read.
  // Hidden lines get none: the notes give the English away.
  function lineNotes(line, hidden) {
    if (hidden) return null;
    const blocks = [];
    // 文法 and 英音法 can each be folded on their own, so I can keep just the one I am working on open.
    const part = (label, list) => h('details', { class: 'line-sounds', open: true },
      h('summary', { class: 'line-sounds-label' }, label), soundList(list));
    if (line.grammar.length) blocks.push(part('文法・言い回し', line.grammar));
    if (line.sounds.length) blocks.push(part('英音法', line.sounds));
    if (!blocks.length) return null;
    return h('details', { class: 'line-notes' }, h('summary', null, '解説'), blocks);
  }

  // ---------- Review (spaced repetition, like Anki) ----------

  // At most this many items never seen before are brought in each day.
  const NEW_PER_DAY = 10;
  const DAY_MS = 86400000;

  // Days since 1970 in local time, so "today" changes at local midnight.
  function today() {
    const d = new Date();
    return Math.floor((d.getTime() - d.getTimezoneOffset() * 60000) / DAY_MS);
  }

  // Kept on this device only: { items: { key: { ivl, ease, reps, lapses, due } }, newDay, newCount, added: [phrase keys] }.
  // Words are always reviewed; a phrase only after "復習に追加" is pressed on it.
  let srs = { items: {}, newDay: 0, newCount: 0, added: [] };

  function loadSrs() {
    const s = loadJSON(KEYS.srs, null);
    if (!isPlainObject(s) || !isPlainObject(s.items)) return;
    // Before the button existed every phrase was reviewed: keep the ones already studied.
    const added = Array.isArray(s.added) ? s.added.filter((k) => typeof k === 'string') : Object.keys(s.items).filter((k) => k.startsWith('c:'));
    srs = { items: s.items, newDay: Number(s.newDay) || 0, newCount: Number(s.newCount) || 0, added };
  }

  const isAdded = (card) => srs.added.includes(`c:${card.id}`);

  function setAdded(card, on) {
    const key = `c:${card.id}`;
    srs.added = srs.added.filter((k) => k !== key);
    if (on) srs.added.push(key);
    saveSrs();
  }

  function saveSrs() {
    saveJSON(KEYS.srs, srs);
  }

  // Everything that can be reviewed: the phrases, and the words of every dialogue (a word in two dialogues counts once).
  function reviewItems() {
    const out = [];
    for (const c of cards.filter(isAdded)) out.push({ key: `c:${c.id}`, kind: 'phrase', card: c, ja: c.ja, en: c.en, listen: c.type === 'listen' });
    const seen = new Set();
    for (const d of dialogues) {
      for (const w of d.words) {
        if (seen.has(w.key)) continue;
        seen.add(w.key);
        out.push({ key: w.key, kind: 'word', word: w, ja: w.ja, en: w.en, source: fullTitle(d) });
      }
    }
    return out;
  }

  function newLeftToday() {
    return Math.max(0, NEW_PER_DAY - (srs.newDay === today() ? srs.newCount : 0));
  }

  // Items due today (oldest first), then new ones up to today's limit.
  function buildQueue() {
    const t = today();
    const items = reviewItems();
    const due = items.filter((it) => srs.items[it.key] && srs.items[it.key].due <= t)
      .sort((a, b) => srs.items[a.key].due - srs.items[b.key].due);
    // New phrases and new words take turns, so both come up from the first day.
    const newPhrases = items.filter((it) => !srs.items[it.key] && it.kind === 'phrase');
    const newWords = items.filter((it) => !srs.items[it.key] && it.kind === 'word');
    const mixed = [];
    while (newPhrases.length || newWords.length) {
      if (newWords.length) mixed.push(newWords.shift());
      if (newPhrases.length) mixed.push(newPhrases.shift());
    }
    const fresh = mixed.slice(0, newLeftToday());
    return [...due, ...fresh];
  }

  // A simplified version of Anki's rule. grade: again | hard | good | easy
  function nextState(prev, grade) {
    const s = prev || { ivl: 0, ease: 2.5, reps: 0, lapses: 0 };
    let { ivl, ease, reps, lapses } = s;
    if (grade === 'again') {
      return { ivl: 0, ease: Math.max(1.3, ease - 0.2), reps: 0, lapses: lapses + 1 };
    }
    if (grade === 'hard') {
      ivl = reps === 0 ? 1 : Math.max(1, Math.round(ivl * 1.2));
      ease = Math.max(1.3, ease - 0.15);
    } else if (grade === 'good') {
      ivl = reps === 0 ? 1 : reps === 1 ? 3 : Math.max(ivl + 1, Math.round(ivl * ease));
    } else {
      ivl = reps === 0 ? 4 : Math.max(ivl + 1, Math.round(ivl * ease * 1.3));
      ease += 0.15;
    }
    return { ivl, ease: Math.round(ease * 100) / 100, reps: reps + 1, lapses };
  }

  function intervalLabel(ivl) {
    if (ivl <= 0) return 'すぐ';
    if (ivl === 1) return '明日';
    if (ivl < 30) return `${ivl}日後`;
    if (ivl < 365) return `${Math.round(ivl / 30)}か月後`;
    return `${Math.round(ivl / 365)}年後`;
  }

  function statusLabel(key) {
    const s = srs.items[key];
    if (!s) return 'まだ覚えていない';
    const days = s.due - today();
    return days <= 0 ? '今日復習する' : `次の復習：${intervalLabel(days)}`;
  }

  const rv = { active: false, queue: [], shown: false, done: 0 };

  function playItem(it) {
    if (it.kind === 'phrase') {
      stopPlayback();
      playModel(it.card);
    } else {
      playWord(it.word);
    }
  }

  const playWord = (w) => playExtra(dialogueManifest, 'audio/dialogues/', w.enKey, w.en);
  const playWordExample = (w) => playExtra(dialogueManifest, 'audio/dialogues/', w.exKey, w.ex);

  function startReview() {
    rv.queue = buildQueue();
    rv.active = rv.queue.length > 0;
    rv.shown = false;
    rv.done = 0;
    renderReview();
    window.scrollTo(0, 0);
    // A listening phrase starts with its sound. This runs from the tap, so the browser lets it play.
    if (rv.active && rv.queue[0].listen) playItem(rv.queue[0]);
  }

  function showAnswer() {
    rv.shown = true;
    renderReview();
    playItem(rv.queue[0]);
  }

  function grade(g) {
    const it = rv.queue.shift();
    const t = today();
    const prev = srs.items[it.key];
    if (!prev) {
      if (srs.newDay !== t) { srs.newDay = t; srs.newCount = 0; }
      srs.newCount += 1;
    }
    const next = nextState(prev, g);
    srs.items[it.key] = { ...next, due: t + next.ivl };
    saveSrs();
    // "Again" comes back a few cards later in the same session.
    if (g === 'again') rv.queue.splice(Math.min(3, rv.queue.length), 0, it);
    else rv.done += 1;
    rv.shown = false;
    stopPlayback();
    if (!rv.queue.length) rv.active = false;
    renderReview();
    if (rv.active && rv.queue[0].listen) playItem(rv.queue[0]);
  }

  function stopReview() {
    stopPlayback();
    rv.active = false;
    rv.queue = [];
    renderReview();
  }

  function itemBadge(it) {
    if (it.kind === 'word') return h('span', { class: 'badge badge-word' }, '単語');
    return h('span', { class: `badge badge-type-${it.card.type}` }, `フレーズ・${TYPE_LABEL[it.card.type]}`);
  }

  function renderReview() {
    const body = $('#review-body');
    if (!rv.active) {
      const t = today();
      const items = reviewItems();
      const due = items.filter((it) => srs.items[it.key] && srs.items[it.key].due <= t).length;
      const fresh = Math.min(items.filter((it) => !srs.items[it.key]).length, newLeftToday());
      const total = due + fresh;
      body.replaceChildren(...[
        rv.done ? h('p', { class: 'notice' }, `おつかれさまでした。${rv.done}枚やりました。`) : null,
        h('section', { class: 'panel' },
          h('h2', null, '今日の復習'),
          h('p', { class: 'review-counts' },
            h('span', null, '復習 ', h('strong', null, due), '枚'),
            h('span', null, '新しい ', h('strong', null, fresh), '枚'),
          ),
          total
            ? h('button', { type: 'button', class: 'btn btn-primary btn-big', onclick: startReview }, '始める')
            : h('p', null, '今日の分は終わりました。また明日。'),
          h('p', { class: 'hint' }, '日本語を見て英語で言ってから「答えを見る」を押し、言えたかどうかで4つのボタンから選びます。忘れたものはすぐまた出て、言えたものは3日後、1週間後…と間をあけて出ます。新しいものは1日' + NEW_PER_DAY + '枚まで。記録はこの端末のブラウザの中だけにあります。'),
        ),
      ].filter(Boolean));
      return;
    }
    const it = rv.queue[0];
    const prev = srs.items[it.key];
    let front;
    if (it.listen) {
      front = h('div', { class: 'review-front' },
        h('button', { type: 'button', class: 'btn', onclick: () => playItem(it) }, icon('play'), 'もう一度聞く'),
        h('p', { class: 'review-ask' }, '聞いて、意味を言ってみましょう'),
      );
    } else {
      front = h('div', { class: 'review-front' },
        h('p', { class: 'review-ja' }, it.ja),
        h('p', { class: 'review-ask' }, '英語で言ってみましょう'),
      );
    }
    const back = rv.shown
      ? h('div', { class: 'review-back' },
          h('p', { class: 'review-en', lang: 'en' }, it.en),
          it.listen ? h('p', { class: 'review-ja-sub' }, it.ja) : null,
          it.kind === 'word' && it.word.ex
            ? h('p', { class: 'review-ex' }, h('span', { lang: 'en' }, it.word.ex), it.word.exJa ? h('span', { class: 'review-ex-ja' }, it.word.exJa) : null)
            : null,
          it.kind === 'phrase' && it.card.notes ? h('p', { class: 'review-note' }, it.card.notes) : null,
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn', onclick: () => playItem(it) }, icon('play'), '聞く'),
            it.kind === 'word' && it.word.ex ? h('button', { type: 'button', class: 'btn', onclick: () => playWordExample(it.word) }, icon('play'), '例文を聞く') : null,
          ),
        )
      : null;
    const grades = [['again', 'もう一回'], ['hard', '難しい'], ['good', 'できた'], ['easy', '簡単']];
    body.replaceChildren(
      h('div', { class: 'review-top' },
        h('span', { class: 'review-left' }, `残り ${rv.queue.length}`),
        h('button', { type: 'button', class: 'btn btn-back', onclick: stopReview }, 'やめる'),
      ),
      h('section', { class: 'panel review-card' }, itemBadge(it), front, back),
      rv.shown
        ? h('div', { class: 'grade-row' },
            grades.map(([g, label]) =>
              h('button', { type: 'button', class: `btn grade grade-${g}`, onclick: () => grade(g) },
                h('span', null, label),
                h('small', null, intervalLabel(nextState(prev, g).ivl)),
              ),
            ),
          )
        : h('button', { type: 'button', class: 'btn btn-primary btn-big', onclick: showAnswer }, '答えを見る'),
    );
  }

  // ---------- Rendering: word list ----------

  function renderWords() {
    const body = $('#words-body');
    const groups = dialogues.filter((d) => d.words.length);
    if (!groups.length) {
      body.replaceChildren(h('p', { class: 'empty' }, '単語がありません。dialogues.json の会話に words を足してください。'));
      return;
    }
    const total = new Set(groups.flatMap((d) => d.words.map((w) => w.key))).size;
    body.replaceChildren(
      h('p', { class: 'hint' }, `会話と独り言に出てきた単語 ${total}語。「復習」タブで、フレーズと一緒に覚えられます。`),
      ...groups.map((d) =>
        h('section', { class: 'scene-group' },
          h('h2', null, fullTitle(d), h('small', null, `${d.words.length}語`)),
          h('ul', { class: 'card-list' }, d.words.map((w) =>
            h('li', null,
              h('details', { class: 'card-row' },
                h('summary', null,
                  h('span', { class: 'row-ja' }, w.ja),
                  h('span', { class: 'row-en', lang: 'en' }, w.en),
                ),
                h('div', { class: 'row-detail' },
                  w.ex ? h('p', { class: 'review-ex' }, h('span', { lang: 'en' }, w.ex), w.exJa ? h('span', { class: 'review-ex-ja' }, w.exJa) : null) : null,
                  h('p', { class: 'hint' }, statusLabel(w.key)),
                  h('div', { class: 'row' },
                    h('button', { type: 'button', class: 'btn', onclick: () => playWord(w) }, icon('play'), '単語を聞く'),
                    w.ex ? h('button', { type: 'button', class: 'btn', onclick: () => playWordExample(w) }, icon('play'), '例文を聞く') : null,
                  ),
                ),
              ),
            ),
          )),
        ),
      ),
    );
  }

  function replaceLine(d, i) {
    const old = document.querySelector(`#dialogue-body .line[data-index="${i}"]`);
    if (old) old.replaceWith(renderLine(d, i));
  }

  // With invert, the chip is on when the setting is false ("英語だけ" is on when dlgShowJa is off).
  function toggleOption(label, key, invert = false) {
    const input = h('input', { type: 'checkbox' });
    input.checked = invert ? !settings[key] : settings[key];
    input.addEventListener('change', () => {
      settings[key] = invert ? !input.checked : input.checked;
      saveSettings();
      if (key === 'dlgHideMine' || key === 'monoHide') dlg.revealed.clear();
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

  function promptParts(d) {
    const partners = [...new Set(d.lines.map((l) => l.speaker).filter((sp) => sp !== d.me))];
    const role = partners.map((sp) => PARTNER_ROLES[sp] || sp).join(' / ');
    const label = (sp) => (sp === d.me ? 'ME' : partners.length > 1 ? `YOU (${sp})` : 'YOU');
    return {
      role,
      iStart: d.lines[0].speaker === d.me,
      script: d.lines.map((l) => `${label(l.speaker)}: ${l.en}`),
    };
  }

  // Script mode: the AI says the partner's lines from the script, with small changes now and then.
  function scriptPrompt(d) {
    const { role, iStart, script } = promptParts(d);
    return [
      "Let's practice an English conversation by voice. I'm a real estate agent in Takamatsu, Japan, and I'm practicing English for work.",
      '',
      `Scene: ${fullTitle(d)}`,
      `You play: ${role}.`,
      'I play: Yoshimoto, a real estate agent.',
      '',
      'Rules:',
      '- Say only your own lines, one at a time, and then wait for me to speak.',
      '- Follow the script below. If I say something a little different that still makes sense, answer naturally and keep going.',
      "- About once in every three of your lines, say it in a different way, or add a short question that isn't in the script, so that I can't rely on memory alone. Then go back to the script.",
      '- If I ask you to repeat, to slow down, or what a word means, answer the way a real person would, and then go on.',
      '- Speak clearly at a natural speed, a little slower than with a native speaker.',
      "- Don't correct me during the role-play.",
      '- When the script ends, give me feedback in Japanese: up to 3 places where my English was wrong or unnatural, each with a better way to say it.',
      '- If I say "もう一回", start again from the first line.',
      `- ${iStart ? 'I will say the first line. Wait for me.' : 'You say the first line. Start now.'}`,
      '',
      'Script:',
      ...script,
    ].join('\n');
  }

  // Real mode: no script. The AI plays the partner freely; the script only shows the topic and the level.
  function realPrompt(d) {
    const { role, iStart, script } = promptParts(d);
    return [
      "Let's do a realistic English role-play by voice. I'm a real estate agent in Takamatsu, Japan, and I'm practicing for real meetings with clients from overseas.",
      '',
      `Scene: ${fullTitle(d)}`,
      `You play: ${role}.`,
      'I play: Yoshimoto, a real estate agent.',
      '',
      'Rules:',
      "- Don't follow a script. Talk like a real person in this situation. Use the reference conversation below only for the topic and the level of English.",
      '- Say one or two sentences at a time, and then wait for me to speak.',
      '- React to what I actually say, and ask your own questions. Bring up at least two things that are not in the reference conversation.',
      '- Speak at a natural speed. Now and then use a word or phrase I may not know, so that I have to ask you about it.',
      '- If I ask you to repeat, to slow down, or what a word means, answer the way a real person would, and then go on.',
      "- Stay in character and don't correct me during the role-play. If I say \"ヒント\", give me one short hint in English and go on.",
      '- After about ten turns each, end the conversation naturally.',
      '- Then give me feedback in Japanese: up to 3 places where my English was wrong or unnatural, each with a better way to say it, and one phrase I could have used at a moment when I got stuck.',
      '- If I say "もう一回", start a new conversation in the same scene.',
      `- ${iStart ? 'I will speak first. Wait for me.' : 'You speak first. Start now.'}`,
      '',
      'Reference conversation:',
      ...script,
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
    const area = h('textarea', { class: 'prompt-text', readonly: true, rows: 6, lang: 'en', 'aria-label': 'AIに貼り付けるプロンプト' });
    area.value = realPrompt(d);
    const copyButton = (label, cls, build) =>
      h('button', { type: 'button', class: `btn ${cls}`, onclick: async () => {
        const text = build(d);
        area.value = text;
        if (await copyText(text)) toast('プロンプトをコピーしました。AIに貼り付けてください。');
        else {
          area.focus();
          area.select();
          toast('コピーできなかったので、下の文を選んでいます。長押しでコピーしてください。');
        }
      } }, label);
    return h('details', { class: 'prompt-box' },
      h('summary', null, 'AIと音声で練習する'),
      h('p', { class: 'hint' }, 'コピーして、音声で話せるAI（Claude や ChatGPT の音声モード）に貼り付けます。AIが相手役になり、最後に日本語で直すところを教えてくれます。'),
      h('div', { class: 'prompt-buttons' },
        h('div', null,
          copyButton('本番に近い形で練習', 'btn-primary', realPrompt),
          h('p', { class: 'hint' }, '台本なし。AIが自分の言葉で質問してきます。'),
        ),
        h('div', null,
          copyButton('台本どおりに練習', '', scriptPrompt),
          h('p', { class: 'hint' }, 'AIが台本の相手役を言います。ときどき言い方を変えてきます。'),
        ),
      ),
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
      const mono = isMono();
      const panel = h('section', { class: 'panel' }, h('h2', null, mono ? '独り言のお題' : '会話の台本'));
      if (!shownDialogues().length) {
        panel.append(h('p', null, mono
          ? 'お題がありません。dialogues.json に "kind": "monologue" の台本を足してください。'
          : '台本がありません。dialogues.json に会話を足してください。'));
      } else {
        panel.append(h('p', { class: 'hint' }, mono
          ? 'お題ごとに、1分くらいの英語の文章を暗誦します。聞いて音読し、言えるようになったら「英語を隠す」で何も見ずに言います。'
          : '選ぶと、1行ずつ聞いたり、通して聞きながら音読したりできます。'));
        const itemList = (items) =>
          h('ul', { class: 'dialogue-list' },
            items.map((item) =>
              h('li', null,
                h('button', { type: 'button', class: 'dialogue-item', onclick: () => openDialogue(item.id) },
                  h('span', { class: 'dialogue-title' }, item.title),
                  h('span', { class: 'dialogue-meta' }, mono ? passageLength(item) : `${item.lines.length}行・自分：${item.me || '未設定'}`),
                ),
              ),
            ),
          );
        for (const g of dialogueGroups()) {
          if (!g.name) {
            panel.append(itemList(g.items));
            continue;
          }
          const box = h('details', { class: 'dialogue-group' },
            h('summary', null, h('span', { class: 'dialogue-group-name' }, g.name), h('small', null, `${g.items.length}本`)),
            itemList(g.items),
          );
          // Open unless the user closed this group earlier in this visit.
          box.open = !dlg.closedGroups.has(g.name);
          box.addEventListener('toggle', () => {
            if (box.open) dlg.closedGroups.delete(g.name);
            else dlg.closedGroups.add(g.name);
          });
          panel.append(box);
        }
      }
      const goal = h('section', { class: 'goal', 'aria-label': '目標' },
        h('h2', null, '目標'),
        h('p', { class: 'goal-ja' }, GOAL.ja),
        h('p', { class: 'goal-en', lang: 'en' }, GOAL.en),
      );
      // The goal sits above the conversations only.
      body.replaceChildren(...(mono ? [panel] : [goal, panel]));
      renderDialogueBar();
      return;
    }

    const mono = d.kind === 'monologue';

    const parts = [
      h('div', { class: 'dialogue-head' },
        h('button', { type: 'button', class: 'btn btn-back', onclick: closeDialogue }, '← 一覧'),
        h('h2', null, d.group || mono ? h('small', { class: 'dialogue-head-group' }, d.group || 'お題') : null, d.title),
      ),
      h('div', { class: 'dialogue-options' },
        toggleOption('英語だけ', 'dlgShowJa', true),
        mono ? toggleOption('英語を隠す', 'monoHide') : toggleOption('自分のセリフを隠す', 'dlgHideMine'),
        speedToggle(),
      ),
      // The AI role-play prompt needs a partner, so 独り言 has none.
      mono ? h('p', { class: 'hint' }, '文を押すとその文だけ、▶ で段落ごとに聞けます。') : promptBox(d),
      h('ol', { class: mono ? 'script script-mono' : 'script' }, d.lines.map((_, i) => renderLine(d, i))),
    ];
    body.replaceChildren(...parts.filter(Boolean));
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
        h('p', { class: 'status-line' }, d.kind === 'monologue'
          ? 'この段落を英語で言ってから「答えを見る」'
          : 'あなたの番です。英語で言ってから「答えを見る」を押してください'),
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
    } else if (settings[hideKey()]) {
      // My lines are hidden: listen to the whole dialogue without a stop, or practise with a stop at each of my turns.
      // In 独り言 every line is mine, so it stops at every paragraph: say it from memory, then check it.
      items.push(
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', onclick: () => runDialogue(0, true) }, icon('play'), '通して聞く'),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => runDialogue(0) }, d.kind === 'monologue' ? '段落ごとに暗誦する' : '自分の番で止まる'),
        ),
      );
    } else {
      items.push(h('button', { type: 'button', class: 'btn btn-primary', onclick: () => runDialogue(0) }, icon('play'), '最初から通して聞く'));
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
    renderVoiceSelect();
    const withAudio = cards.filter((c) => hasOwn(manifest, c.id)).length;
    const speechText = !('speechSynthesis' in window) ? '使えません' : voice ? voice.name : '既定の英語の声';
    const items = [
      ['フレーズ', loaded ? `${cards.length}個` : '–'],
      ['会話', `${dialogues.filter((d) => d.kind === 'dialogue').length}本`],
      ['独り言', `${dialogues.filter((d) => d.kind === 'monologue').length}本`],
      ['音声ファイル', loaded ? `${withAudio}個（ないものは読み上げ機能で再生）` : '–'],
      ['読み上げの声', speechText],
      ['設定の保存', storageOk ? 'このブラウザに保存しています' : '保存できません'],
    ];
    $('#env-info').replaceChildren(...items.flatMap(([dt, dd]) => [h('dt', null, dt), h('dd', null, dd)]));
  }

  // ---------- Views ----------

  function showView(view) {
    if (view === state.view) return;
    // 会話 and 独り言 share one view: remember which script was open on the tab being left.
    if (isScriptView(state.view)) dlg.openIds[kindOfView(state.view)] = dlg.id;
    state.view = view;
    for (const t of document.querySelectorAll('.tab')) {
      if (t.dataset.view === view) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    }
    const shown = isScriptView(view) ? 'dialogues' : view;
    for (const name of ['dialogues', 'review', 'list', 'words', 'settings']) $(`#view-${name}`).hidden = name !== shown;
    stopPlayback();
    dlg.phase = 'idle';
    dlg.current = -1;
    if (isScriptView(view)) {
      const id = dlg.openIds[kindOfView(view)];
      if (id !== dlg.id) {
        dlg.id = id;
        dlg.revealed.clear();
      }
      $('#view-dialogues').setAttribute('aria-label', view === 'monologues' ? '独り言' : '会話');
      renderDialogues();
    }
    if (view === 'list') renderList();
    if (view === 'review') { rv.active = false; rv.done = 0; renderReview(); }
    if (view === 'words') renderWords();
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
    $('#voice-select').addEventListener('change', onVoiceChange);
    $('#btn-voice-test').addEventListener('click', testVoice);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopPlayback();
        if (dlg.phase === 'playing' || dlg.phase === 'single') {
          dlg.phase = 'idle';
          dlg.current = -1;
          if (isScriptView(state.view)) renderDialogues();
        }
      }
    });
  }

  async function init() {
    await ensureUnlocked();
    checkStorage();
    settings = cleanSettings(loadJSON(KEYS.settings, null));
    loadSrs();

    bindUI();
    initSpeech();

    // Never rejects; applied whether or not cards.json loads.
    Promise.all([loadDialogues(), loadDialogueManifest()]).then(([result, m]) => {
      dialogues = result.list;
      dialogueWarnings = result.warnings;
      dialogueError = result.error;
      dialogueManifest = m;
      if (isScriptView(state.view)) renderDialogues();
      if (state.view === 'words') renderWords();
      if (state.view === 'review' && !rv.active) renderReview();
    });

    try {
      const [{ cards: list, warnings }, m] = await Promise.all([loadCards(), loadManifest()]);
      cards = list;
      manifest = m;
      loaded = true;
      showWarnings(warnings);
    } catch (err) {
      showLoadError(err);
      renderSettings();
      return;
    }

    if (state.view === 'list') renderList();
    if (state.view === 'review' && !rv.active) renderReview();
  }

  init();
})();
