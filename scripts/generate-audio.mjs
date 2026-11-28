#!/usr/bin/env node
// cards.json の en を無料の音声合成モデル Kokoro（Apache-2.0）で読み上げ、
// audio/<id>.mp3 と audio/manifest.json をそろえる。登録もキーも要らない。
//
//   node scripts/generate-audio.mjs            足りない音声を作り、消えたカードの音声を消す
//   node scripts/generate-audio.mjs --dry-run  何をするかを表示するだけ（モデルを読み込まない・ファイルを書かない）
//
// 環境変数
//   TTS_VOICE  声（既定は af_heart。af_ で始まるのが米国英語の女性、am_ が男性）

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { Mp3Encoder } from '@breezystack/lamejs';

export const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const MODEL_DTYPE = 'q8';
export const DEFAULT_VOICE_ID = 'af_heart';
const MP3_KBPS = 64;
const SENTENCE_GAP_SEC = 0.15;

// Kokoro cuts off text past roughly 400 characters without an error, so longer
// text is read in pieces of at most this many characters and joined.
export const MAX_CHUNK_CHARS = 300;

// The id becomes a file name, so keep it to safe characters (same rule as app.js).
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Hash of everything that changes how a card sounds: model, its precision, voice and text. */
export function audioHash(text, voiceId, engine = `${MODEL_ID}@${MODEL_DTYPE}`) {
  return createHash('sha256').update(JSON.stringify([engine, voiceId, text])).digest('hex').slice(0, 16);
}

export function splitSentences(text) {
  return text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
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

/** Parse cards.json and return [{ id, en }]. Throws with every problem listed. */
export function parseCards(text) {
  let data;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`cards.json が JSON として読めません：${err.message}`);
  }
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
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    const label = id ? `${where}（${id}）` : where;
    if (!id) problems.push(`${label}：id がありません。`);
    else if (!ID_RE.test(id)) problems.push(`${label}：id には半角英数字・ハイフン・アンダースコアだけを使ってください（先頭は英数字）。`);
    else if (seen.has(id)) problems.push(`${label}：同じ id のカードがほかにもあります。`);
    const en = typeof raw.en === 'string' ? raw.en.trim() : '';
    if (!en) problems.push(`${label}：en が空です。`);
    else if (splitSentences(en).some((s) => s.length > MAX_CHUNK_CHARS)) {
      problems.push(`${label}：en の1文が長すぎます（${MAX_CHUNK_CHARS}文字まで）。文を分けてください。`);
    }
    if (id && ID_RE.test(id) && !seen.has(id) && en) cards.push({ id, en });
    if (id) seen.add(id);
  });
  if (problems.length) throw new Error(`cards.json に直すところがあります。\n- ${problems.join('\n- ')}`);
  return cards;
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

/** synthesize(text) -> mp3 Buffer. The model is downloaded and loaded on the first call only. */
export function createKokoroSynthesizer({ voiceId = DEFAULT_VOICE_ID, log = console.log } = {}) {
  let loading = null;
  const load = () => {
    loading ??= (async () => {
      log(`音声のモデルを読み込みます（${MODEL_ID}）。`);
      const { KokoroTTS } = await import('kokoro-js');
      const tts = await KokoroTTS.from_pretrained(MODEL_ID, { dtype: MODEL_DTYPE, device: 'cpu' });
      if (!Object.prototype.hasOwnProperty.call(tts.voices, voiceId)) {
        throw new Error(`声「${voiceId}」はありません。使える声：${Object.keys(tts.voices).join(', ')}`);
      }
      return tts;
    })();
    return loading;
  };
  return async (text) => {
    const tts = await load();
    const parts = [];
    let sampleRate = 24000;
    for (const chunk of chunkText(text)) {
      const audio = await tts.generate(chunk, { voice: voiceId });
      sampleRate = audio.sampling_rate;
      parts.push(audio.audio);
    }
    return encodeMp3(joinPcm(parts, sampleRate), sampleRate);
  };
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

/**
 * Bring audio/ in line with cards.json.
 * synthesize(text) -> Buffer of mp3. Not called on a dry run or when nothing needs audio.
 */
export async function generateAudio({
  rootDir,
  voiceId = DEFAULT_VOICE_ID,
  synthesize = null,
  dryRun = false,
  log = console.log,
  warn = console.warn,
}) {
  const audioDir = path.join(rootDir, 'audio');
  const manifestPath = path.join(audioDir, 'manifest.json');

  const cards = parseCards(await readFile(path.join(rootDir, 'cards.json'), 'utf8'));
  const ids = new Set(cards.map((c) => c.id));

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
      for (const [id, entry] of Object.entries(parsed)) {
        if (isPlainObject(entry) && typeof entry.hash === 'string') oldManifest.set(id, entry.hash);
      }
    } else {
      warn('audio/manifest.json が読めないため、作り直します。');
    }
  }

  const files = new Set(await listMp3(audioDir));

  const toCreate = [];
  const newManifest = new Map();
  for (const card of cards) {
    const hash = audioHash(card.en, voiceId);
    let reason = null;
    if (!oldManifest.has(card.id)) reason = '新しいカード';
    else if (oldManifest.get(card.id) !== hash) reason = '英文か声の設定が変わった';
    else if (!files.has(`${card.id}.mp3`)) reason = 'mp3 がない';
    if (reason) toCreate.push({ ...card, hash, reason });
    else newManifest.set(card.id, hash);
  }
  const toDelete = [...files].filter((f) => !ids.has(f.slice(0, -'.mp3'.length))).sort();
  const droppedEntries = [...oldManifest.keys()].filter((id) => !ids.has(id) && !files.has(`${id}.mp3`)).sort();

  if (toCreate.length && !dryRun && !synthesize) throw new Error('音声を作る関数（synthesize）が渡されていません。');

  const created = [];
  if (toCreate.length && !dryRun) await mkdir(audioDir, { recursive: true });
  for (const item of toCreate) {
    log(`${dryRun ? '作成予定' : '作成'}: ${item.id}（${item.reason}）"${item.en}"`);
    if (!dryRun) {
      const audio = await synthesize(item.en);
      if (!audio || !audio.length) throw new Error(`${item.id} の音声が空でした。`);
      await writeFile(path.join(audioDir, `${item.id}.mp3`), audio);
    }
    newManifest.set(item.id, item.hash);
    created.push(item.id);
  }

  for (const file of toDelete) {
    log(`${dryRun ? '削除予定' : '削除'}: ${file}（cards.json にないカード）`);
    if (!dryRun) await unlink(path.join(audioDir, file));
  }
  for (const id of droppedEntries) log(`${dryRun ? '削除予定' : '削除'}: manifest の ${id}（cards.json にないカード）`);

  const sorted = Object.fromEntries([...newManifest.keys()].sort().map((id) => [id, { hash: newManifest.get(id) }]));
  const newManifestText = `${JSON.stringify(sorted, null, 2)}\n`;
  const manifestChanged = newManifestText !== oldManifestText;
  if (manifestChanged && !dryRun) {
    await mkdir(audioDir, { recursive: true });
    await writeFile(manifestPath, newManifestText);
  }

  if (!created.length && !toDelete.length && !manifestChanged) {
    log('変更はありません。');
  } else {
    log(`${dryRun ? '予定' : '結果'}: 作成 ${created.length}件・削除 ${toDelete.length}件`);
  }
  return { created, deleted: toDelete, manifestChanged };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const voiceId = process.env.TTS_VOICE || DEFAULT_VOICE_ID;
  console.log(`声: ${voiceId}（${MODEL_ID}）${dryRun ? '／確認だけ（--dry-run）' : ''}`);

  const synthesize = dryRun ? null : createKokoroSynthesizer({ voiceId });
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  await generateAudio({ rootDir, voiceId, synthesize, dryRun });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    const message = String(err && err.message ? err.message : err);
    console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${message.replace(/\n/g, '%0A')}` : `エラー: ${message}`);
    process.exitCode = 1;
  });
}
