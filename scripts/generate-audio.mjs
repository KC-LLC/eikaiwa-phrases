#!/usr/bin/env node
// cards.json と dialogues.json の英文を無料の音声合成モデル Kokoro（Apache-2.0）で読み上げ、
// mp3 と manifest をそろえる。登録もキーも要らない。
//   カード: audio/<id>.mp3 と audio/manifest.json
//           英文が2文以上のカードは、1文ずつの audio/<id>.s<文の番号>.mp3 も作る
//           使える型（chunks）の例文は audio/<id>.c<型の番号>.mp3
//   会話:   audio/dialogues/<会話のid>-<行の番号>.mp3 と audio/dialogues/manifest.json
//           2文以上のセリフは、1文ずつの audio/dialogues/<会話のid>-<行の番号>.s<文の番号>.mp3 も作る
//           単語（words）は audio/dialogues/<会話のid>.w<単語の番号>.mp3、その例文は .x<単語の番号>.mp3
//
//   node scripts/generate-audio.mjs            足りない音声を作り、消えたカードや行の音声を消す
//   node scripts/generate-audio.mjs --dry-run  何をするかを表示するだけ（モデルを読み込まない・ファイルを書かない）
//
// 環境変数
//   TTS_VOICE  カードの声（既定は af_heart。af_ で始まるのが米国英語の女性、am_ が男性）
//   会話の声は dialogues.json の voices で話者ごとに決める。

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Mp3Encoder } from '@breezystack/lamejs';

export const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const MODEL_DTYPE = 'q8';
export const DEFAULT_VOICE_ID = 'af_heart';
// In dialogues, "me" uses the card voice and everyone else a different one, so the two are easy to tell apart.
export const DEFAULT_ME_VOICE_ID = DEFAULT_VOICE_ID;
export const DEFAULT_PARTNER_VOICE_ID = 'am_michael';
const MP3_KBPS = 64;
const SENTENCE_GAP_SEC = 0.15;

// Kokoro cuts off text past roughly 400 characters without an error, so longer
// text is read in pieces of at most this many characters and joined.
export const MAX_CHUNK_CHARS = 300;

// The id becomes a file name, so keep it to safe characters (same rule as app.js).
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const VOICE_RE = /^[a-z]{2}_[a-z]+$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

/** Hash of everything that changes how a line sounds: model, its precision, voice and text. */
export function audioHash(text, voiceId, engine = `${MODEL_ID}@${MODEL_DTYPE}`) {
  return createHash('sha256').update(JSON.stringify([engine, voiceId, text])).digest('hex').slice(0, 16);
}

// A sentence ends at ., ! or ? (plus a closing quote or bracket) followed by a space.
// A period after one of these abbreviations does not end a sentence.
// app.js has the same function (splitSentences); keep the two in step, because the app
// plays audio/<id>.s<n>.mp3 for the n-th sentence it finds.
const SENTENCE_END_RE = /[.!?]+["')\]]*\s+/g;
const ABBREVIATION_RE = /(?:^|\s)(?:Mr|Mrs|Ms|Dr|vs|e\.g|i\.e|a\.m|p\.m|U\.S)\.\s*$/i;

export function splitSentences(text) {
  const out = [];
  let start = 0;
  for (const m of text.matchAll(SENTENCE_END_RE)) {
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

/** Key (and file name without .mp3) of the n-th sentence of a card or dialogue line, n from 1. "." cannot appear in an id, so it never collides with one. */
export const sentenceKey = (key, n) => `${key}.s${n}`;

/**
 * Key of the audio that belongs to the n-th entry (from 1, counted in the JSON file) of a card's chunks
 * or a dialogue's words. kind: 'c' = example of a chunk, 'w' = a word, 'x' = example of a word.
 * app.js builds the same keys (extraKey).
 */
export const extraKey = (id, kind, n) => `${id}.${kind}${n}`;

/**
 * What is read aloud for a word or an example: the placeholders "~" and "..." are left out,
 * so "go easy on ~" is read as "go easy on". app.js has the same function.
 */
export function speechText(text) {
  return text.replace(/[~〜～…]|\.{3}/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Text with two or more sentences also gets one mp3 per sentence, so each can be heard alone. */
export function audioItems(key, text, voice) {
  const whole = { key, text, voice };
  const sentences = splitSentences(text);
  if (sentences.length < 2) return [whole];
  return [whole, ...sentences.map((sentence, i) => ({ key: sentenceKey(key, i + 1), text: sentence, voice }))];
}

/** Pieces to read one at a time. Short text (almost every card) stays in one piece. */
export function chunkText(text) {
  if (text.length <= MAX_CHUNK_CHARS) return [text];
  const chunks = [];
  let current = '';
  for (const sentence of splitSentences(text)) {
    if (current && current.length + 1 + sentence.length > MAX_CHUNK_CHARS) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function checkEnglish(en, label, problems) {
  if (!en) problems.push(`${label}：en が空です。`);
  else if (splitSentences(en).some((s) => s.length > MAX_CHUNK_CHARS)) {
    problems.push(`${label}：en の1文が長すぎます（${MAX_CHUNK_CHARS}文字まで）。文を分けてください。`);
  }
}

// sounds (the English sound rules for the sentence) should always be written, but a missing
// one only warns: the card or line still gets its audio and is published.
// Returns 'missing', 'bad' or '' (fine).
function soundsProblem(v) {
  if (v == null) return 'missing';
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return 'bad';
  return v.some((x) => x.trim()) ? '' : 'missing';
}

const SOUNDS_BAD = 'sounds は文字列の配列（[ "…", "…" ]）にしてください。';
const SOUNDS_MISSING = '英音法の説明（sounds）がありません。';

function parseJson(text, file) {
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`${file} が JSON として読めません：${err.message}`);
  }
}

/** Parse cards.json and return [{ id, en, examples: [{ n, text }] }]. Throws with every problem listed; a missing sounds only goes to warn. */
export function parseCards(text, { warn = () => {} } = {}) {
  const data = parseJson(text, 'cards.json');
  if (!Array.isArray(data)) throw new Error('cards.json は配列（[ ... ]）にしてください。');

  const problems = [];
  const seen = new Set();
  const cards = [];
  data.forEach((raw, i) => {
    const where = `${i + 1}枚目`;
    if (!isPlainObject(raw)) {
      problems.push(`${where}：カードが { } の形になっていません。`);
      return;
    }
    const id = str(raw.id);
    const label = id ? `${where}（${id}）` : where;
    if (!id) problems.push(`${label}：id がありません。`);
    else if (!ID_RE.test(id)) problems.push(`${label}：id には半角英数字・ハイフン・アンダースコアだけを使ってください（先頭は英数字）。`);
    else if (seen.has(id)) problems.push(`${label}：同じ id のカードがほかにもあります。`);
    const en = str(raw.en);
    checkEnglish(en, label, problems);
    // The example sentence of each chunk is read aloud too. n is its place in the file, as in app.js.
    const examples = [];
    (Array.isArray(raw.chunks) ? raw.chunks : []).forEach((chunk, k) => {
      const text = isPlainObject(chunk) && str(chunk.en) ? speechText(str(chunk.ex)) : '';
      if (text) examples.push({ n: k + 1, text });
    });
    if (id && ID_RE.test(id) && !seen.has(id) && en) cards.push({ id, en, examples });
    if (id) seen.add(id);
    const sp = soundsProblem(raw.sounds);
    if (sp) warn(`cards.json の${label}：${sp === 'bad' ? SOUNDS_BAD : SOUNDS_MISSING}`);
  });
  if (problems.length) throw new Error(`cards.json に直すところがあります。\n- ${problems.join('\n- ')}`);
  return cards;
}

/** Parse dialogues.json and return [{ id, lines: [{ en, voice }], words: [{ n, en, ex }] }]. Throws with every problem listed; a missing sounds only goes to warn. */
export function parseDialogues(text, { warn = () => {} } = {}) {
  const data = parseJson(text, 'dialogues.json');
  if (!Array.isArray(data)) throw new Error('dialogues.json は配列（[ ... ]）にしてください。');

  const problems = [];
  const seen = new Set();
  const dialogues = [];
  data.forEach((raw, i) => {
    const where = `${i + 1}つ目の会話`;
    if (!isPlainObject(raw)) {
      problems.push(`${where}：会話が { } の形になっていません。`);
      return;
    }
    const id = str(raw.id);
    const label = id ? `${where}（${id}）` : where;
    if (!id) problems.push(`${label}：id がありません。`);
    else if (!ID_RE.test(id)) problems.push(`${label}：id には半角英数字・ハイフン・アンダースコアだけを使ってください（先頭は英数字）。`);
    else if (seen.has(id)) problems.push(`${label}：同じ id の会話がほかにもあります。`);
    if (!str(raw.title)) problems.push(`${label}：title がありません。`);
    const me = str(raw.me);
    if (!me) problems.push(`${label}：me（自分の話者の名前）がありません。`);

    const voices = {};
    if (raw.voices != null) {
      if (!isPlainObject(raw.voices)) problems.push(`${label}：voices は { "話者": "声" } の形にしてください。`);
      else {
        for (const [speaker, voice] of Object.entries(raw.voices)) {
          if (typeof voice !== 'string' || !VOICE_RE.test(voice)) problems.push(`${label}：voices の「${speaker}」の声の名前が正しくありません（例：af_heart）。`);
          else voices[speaker] = voice;
        }
      }
    }

    const lines = [];
    const soundsLines = { missing: [], bad: [] };
    if (!Array.isArray(raw.lines) || raw.lines.length === 0) {
      problems.push(`${label}：lines にセリフがありません。`);
    } else {
      raw.lines.forEach((line, j) => {
        const lineLabel = `${label}の${j + 1}行目`;
        if (!isPlainObject(line)) {
          problems.push(`${lineLabel}：{ } の形になっていません。`);
          return;
        }
        const speaker = str(line.speaker);
        if (!speaker) problems.push(`${lineLabel}：speaker がありません。`);
        const en = str(line.en);
        checkEnglish(en, lineLabel, problems);
        lines.push({ en, voice: voices[speaker] || (speaker === me ? DEFAULT_ME_VOICE_ID : DEFAULT_PARTNER_VOICE_ID), speaker });
        const sp = soundsProblem(line.sounds);
        if (sp) soundsLines[sp].push(j + 1);
      });
      if (soundsLines.bad.length) warn(`dialogues.json の${label}の${soundsLines.bad.join('・')}行目：${SOUNDS_BAD}`);
      if (soundsLines.missing.length) warn(`dialogues.json の${label}の${soundsLines.missing.join('・')}行目：${SOUNDS_MISSING}`);
      if (me && lines.length && !lines.some((l) => l.speaker === me)) {
        problems.push(`${label}：me の「${me}」のセリフがありません。speaker と同じ名前にしてください。`);
      }
    }
    // Words to learn: the word and its example sentence are read aloud. A word without en or ja is skipped, as in app.js.
    const words = [];
    (Array.isArray(raw.words) ? raw.words : []).forEach((w, k) => {
      if (!isPlainObject(w) || !str(w.en) || !str(w.ja)) return;
      words.push({ n: k + 1, en: speechText(str(w.en)), ex: speechText(str(w.ex)) });
    });
    if (id) seen.add(id);
    dialogues.push({ id, lines, words });
  });
  if (problems.length) throw new Error(`dialogues.json に直すところがあります。\n- ${problems.join('\n- ')}`);
  return dialogues;
}

/** Float32 PCM (-1..1, mono) -> mp3 bytes. */
export function encodeMp3(samples, sampleRate) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const encoder = new Mp3Encoder(1, sampleRate, MP3_KBPS);
  const parts = [];
  const block = 1152;
  for (let i = 0; i < pcm.length; i += block) {
    const out = encoder.encodeBuffer(pcm.subarray(i, i + block));
    if (out.length) parts.push(Buffer.from(out));
  }
  const end = encoder.flush();
  if (end.length) parts.push(Buffer.from(end));
  return Buffer.concat(parts);
}

function joinPcm(parts, sampleRate) {
  if (parts.length === 1) return parts[0];
  const gap = Math.round(sampleRate * SENTENCE_GAP_SEC);
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0) + gap * (parts.length - 1));
  let offset = 0;
  parts.forEach((p, i) => {
    out.set(p, offset);
    offset += p.length + (i < parts.length - 1 ? gap : 0);
  });
  return out;
}

/**
 * synthesize(text, voice) -> mp3 Buffer. The model is downloaded and loaded on first use only.
 * synthesize.checkVoices(voices) throws before anything is generated if a voice does not exist.
 */
export function createKokoroSynthesizer({ voiceId = DEFAULT_VOICE_ID, log = console.log } = {}) {
  let loading = null;
  const load = () => {
    loading ??= (async () => {
      log(`音声のモデルを読み込みます（${MODEL_ID}）。`);
      const { KokoroTTS } = await import('kokoro-js');
      return KokoroTTS.from_pretrained(MODEL_ID, { dtype: MODEL_DTYPE, device: 'cpu' });
    })();
    return loading;
  };
  const synthesize = async (text, voice = voiceId) => {
    const tts = await load();
    const parts = [];
    let sampleRate = 24000;
    for (const chunk of chunkText(text)) {
      const audio = await tts.generate(chunk, { voice });
      sampleRate = audio.sampling_rate;
      parts.push(audio.audio);
    }
    return encodeMp3(joinPcm(parts, sampleRate), sampleRate);
  };
  synthesize.checkVoices = async (voices) => {
    const tts = await load();
    const missing = voices.filter((v) => !Object.prototype.hasOwnProperty.call(tts.voices, v));
    if (missing.length) throw new Error(`声「${missing.join('、')}」はありません。使える声：${Object.keys(tts.voices).join(', ')}`);
  };
  return synthesize;
}

async function readTextIfExists(file) {
  try {
    return await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

async function listMp3(dir) {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith('.mp3'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

/** Work out what one audio folder needs. items: [{ key, text, voice }] */
async function planFolder(dir, items, warn) {
  const manifestPath = path.join(dir, 'manifest.json');
  const oldManifestText = await readTextIfExists(manifestPath);
  const oldManifest = new Map();
  if (oldManifestText != null) {
    let parsed = null;
    try {
      parsed = JSON.parse(oldManifestText);
    } catch {
      // handled below
    }
    if (isPlainObject(parsed)) {
      for (const [key, entry] of Object.entries(parsed)) {
        if (isPlainObject(entry) && typeof entry.hash === 'string') oldManifest.set(key, entry.hash);
      }
    } else {
      warn(`${path.basename(path.dirname(manifestPath))}/manifest.json が読めないため、作り直します。`);
    }
  }

  const files = new Set(await listMp3(dir));
  const keys = new Set(items.map((i) => i.key));
  const toCreate = [];
  const newManifest = new Map();
  for (const item of items) {
    const hash = audioHash(item.text, item.voice);
    let reason = null;
    if (!oldManifest.has(item.key)) reason = '新しい';
    else if (oldManifest.get(item.key) !== hash) reason = '英文か声の設定が変わった';
    else if (!files.has(`${item.key}.mp3`)) reason = 'mp3 がない';
    if (reason) toCreate.push({ ...item, hash, reason });
    else newManifest.set(item.key, hash);
  }
  const toDelete = [...files].filter((f) => !keys.has(f.slice(0, -'.mp3'.length))).sort();
  const droppedEntries = [...oldManifest.keys()].filter((k) => !keys.has(k) && !files.has(`${k}.mp3`)).sort();
  return { dir, manifestPath, oldManifestText, toCreate, toDelete, droppedEntries, newManifest, empty: items.length === 0 };
}

async function applyFolder(plan, { label, synthesize, dryRun, log }) {
  const created = [];
  if (plan.toCreate.length && !dryRun) await mkdir(plan.dir, { recursive: true });
  for (const item of plan.toCreate) {
    log(`${dryRun ? '作成予定' : '作成'}: ${label}${item.key}（${item.reason}、${item.voice}）"${item.text}"`);
    if (!dryRun) {
      const audio = await synthesize(item.text, item.voice);
      if (!audio || !audio.length) throw new Error(`${label}${item.key} の音声が空でした。`);
      await writeFile(path.join(plan.dir, `${item.key}.mp3`), audio);
    }
    plan.newManifest.set(item.key, item.hash);
    created.push(item.key);
  }
  for (const file of plan.toDelete) {
    log(`${dryRun ? '削除予定' : '削除'}: ${label}${file}（もう使われていない）`);
    if (!dryRun) await unlink(path.join(plan.dir, file));
  }
  for (const key of plan.droppedEntries) log(`${dryRun ? '削除予定' : '削除'}: ${label}manifest の ${key}（もう使われていない）`);

  const sorted = Object.fromEntries([...plan.newManifest.keys()].sort().map((k) => [k, { hash: plan.newManifest.get(k) }]));
  const newManifestText = `${JSON.stringify(sorted, null, 2)}\n`;
  // A folder that never had audio and still has none gets no manifest.
  const manifestChanged = newManifestText !== plan.oldManifestText && !(plan.empty && plan.oldManifestText == null);
  if (manifestChanged && !dryRun) {
    await mkdir(plan.dir, { recursive: true });
    await writeFile(plan.manifestPath, newManifestText);
  }
  return { created, deleted: plan.toDelete, manifestChanged };
}

/**
 * Bring audio/ (cards) and audio/dialogues/ (dialogue lines) in line with the JSON files.
 * synthesize(text, voice) -> Buffer of mp3. Not called on a dry run or when nothing needs audio.
 */
export async function generateAudio({
  rootDir,
  voiceId = DEFAULT_VOICE_ID,
  synthesize = null,
  dryRun = false,
  log = console.log,
  warn = console.warn,
}) {
  const cards = parseCards(await readFile(path.join(rootDir, 'cards.json'), 'utf8'), { warn });
  const dialoguesText = await readTextIfExists(path.join(rootDir, 'dialogues.json'));
  const dialogues = dialoguesText == null ? [] : parseDialogues(dialoguesText, { warn });

  const cardItems = cards.flatMap((c) => [
    ...audioItems(c.id, c.en, voiceId),
    ...c.examples.map((e) => ({ key: extraKey(c.id, 'c', e.n), text: e.text, voice: voiceId })),
  ]);
  // Words and their examples are read in the card voice, whoever said them in the dialogue.
  const lineItems = dialogues.flatMap((d) => [
    ...d.lines.flatMap((l, i) => audioItems(`${d.id}-${i + 1}`, l.en, l.voice)),
    ...d.words.flatMap((w) => [
      w.en ? { key: extraKey(d.id, 'w', w.n), text: w.en, voice: voiceId } : null,
      w.ex ? { key: extraKey(d.id, 'x', w.n), text: w.ex, voice: voiceId } : null,
    ].filter(Boolean)),
  ]);

  const cardPlan = await planFolder(path.join(rootDir, 'audio'), cardItems, warn);
  const linePlan = await planFolder(path.join(rootDir, 'audio', 'dialogues'), lineItems, warn);

  const needed = [...cardPlan.toCreate, ...linePlan.toCreate];
  if (needed.length && !dryRun) {
    if (!synthesize) throw new Error('音声を作る関数（synthesize）が渡されていません。');
    if (typeof synthesize.checkVoices === 'function') await synthesize.checkVoices([...new Set(needed.map((i) => i.voice))]);
  }

  const options = { synthesize, dryRun, log };
  const cardResult = await applyFolder(cardPlan, { ...options, label: '' });
  const lineResult = await applyFolder(linePlan, { ...options, label: 'dialogues/' });

  const created = [...cardResult.created, ...lineResult.created.map((k) => `dialogues/${k}`)];
  const deleted = [...cardResult.deleted, ...lineResult.deleted.map((f) => `dialogues/${f}`)];
  const manifestChanged = cardResult.manifestChanged || lineResult.manifestChanged;

  if (!created.length && !deleted.length && !manifestChanged) {
    log('変更はありません。');
  } else {
    log(`${dryRun ? '予定' : '結果'}: 作成 ${created.length}件・削除 ${deleted.length}件`);
  }
  return { created, deleted, manifestChanged };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const voiceId = process.env.TTS_VOICE || DEFAULT_VOICE_ID;
  console.log(`カードの声: ${voiceId}（${MODEL_ID}）${dryRun ? '／確認だけ（--dry-run）' : ''}`);

  const synthesize = dryRun ? null : createKokoroSynthesizer({ voiceId });
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  // In Actions, ::warning:: puts the message on the run's summary page.
  const warn = (m) => console.warn(process.env.GITHUB_ACTIONS === 'true' ? `::warning::${m}` : `注意: ${m}`);
  await generateAudio({ rootDir, voiceId, synthesize, dryRun, warn });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    const message = String(err && err.message ? err.message : err);
    console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${message.replace(/\n/g, '%0A')}` : `エラー: ${message}`);
    process.exitCode = 1;
  });
}
