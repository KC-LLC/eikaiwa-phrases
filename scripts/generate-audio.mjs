#!/usr/bin/env node
// cards.json の en を Amazon Polly で読み上げ、audio/<id>.mp3 と audio/manifest.json をそろえる。
//
//   node scripts/generate-audio.mjs            足りない音声を作り、消えたカードの音声を消す
//   node scripts/generate-audio.mjs --dry-run  何をするかを表示するだけ（AWS を呼ばない・ファイルを書かない）
//
// 環境変数
//   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY  Polly を呼ぶキー（必要な権限は polly:SynthesizeSpeech だけ）
//   POLLY_VOICE_ID  声（既定は Joanna。neural に対応した声を選ぶ）
//   POLLY_REGION    リージョン（既定は AWS_REGION、なければ us-east-1）

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ENGINE = 'neural';
export const DEFAULT_VOICE_ID = 'Joanna';
export const DEFAULT_REGION = 'us-east-1';

// The id becomes a file name, so keep it to safe characters (same rule as app.js).
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Hash of everything that changes how a card sounds. The region does not. */
export function audioHash(text, voiceId, engine = ENGINE) {
  return createHash('sha256').update(JSON.stringify([engine, voiceId, text])).digest('hex').slice(0, 16);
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
    if (id && ID_RE.test(id) && !seen.has(id) && en) cards.push({ id, en });
    if (id) seen.add(id);
  });
  if (problems.length) throw new Error(`cards.json に直すところがあります。\n- ${problems.join('\n- ')}`);
  return cards;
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
 * synthesize(text) -> Buffer of mp3. Pass null when there are no AWS credentials:
 * cards that need audio are then left out of the manifest, so the app falls back to speech synthesis.
 */
export async function generateAudio({
  rootDir,
  voiceId = DEFAULT_VOICE_ID,
  engine = ENGINE,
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
    const hash = audioHash(card.en, voiceId, engine);
    let reason = null;
    if (!oldManifest.has(card.id)) reason = '新しいカード';
    else if (oldManifest.get(card.id) !== hash) reason = '英文か声の設定が変わった';
    else if (!files.has(`${card.id}.mp3`)) reason = 'mp3 がない';
    if (reason) toCreate.push({ ...card, hash, reason });
    else newManifest.set(card.id, hash);
  }
  const toDelete = [...files].filter((f) => !ids.has(f.slice(0, -'.mp3'.length))).sort();
  const droppedEntries = [...oldManifest.keys()].filter((id) => !ids.has(id) && !files.has(`${id}.mp3`)).sort();

  const created = [];
  const skipped = [];
  if (toCreate.length && !synthesize && !dryRun) {
    warn(`AWS の認証情報がないため、${toCreate.length}枚の音声を作りませんでした。これらのカードはブラウザの読み上げ機能で再生されます。`);
    for (const item of toCreate) {
      log(`保留: ${item.id}（${item.reason}）`);
      skipped.push(item.id);
    }
  } else {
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
    log(`${dryRun ? '予定' : '結果'}: 作成 ${created.length}件・削除 ${toDelete.length}件${skipped.length ? `・保留 ${skipped.length}件` : ''}`);
  }
  return { created, deleted: toDelete, skipped, manifestChanged };
}

export async function createPollySynthesizer({ region, voiceId, engine = ENGINE }) {
  const { PollyClient, SynthesizeSpeechCommand } = await import('@aws-sdk/client-polly');
  const client = new PollyClient({ region });
  return async (text) => {
    const res = await client.send(
      new SynthesizeSpeechCommand({ Engine: engine, VoiceId: voiceId, OutputFormat: 'mp3', Text: text, TextType: 'text' }),
    );
    if (!res.AudioStream) throw new Error('Polly から音声が返ってきませんでした。');
    return Buffer.from(await res.AudioStream.transformToByteArray());
  };
}

function hintFor(err) {
  switch (err && err.name) {
    case 'UnrecognizedClientException':
    case 'InvalidSignatureException':
    case 'AccessDeniedException':
    case 'CredentialsProviderError':
      return 'AWS のキーと権限を確かめてください（必要な権限は polly:SynthesizeSpeech だけです）。';
    case 'ValidationException':
    case 'InvalidParameterValueException':
    case 'EngineNotSupportedException':
      return '声の名前（POLLY_VOICE_ID）が neural に対応しているか、リージョン（POLLY_REGION）で neural が使えるかを確かめてください。';
    case 'TextLengthExceededException':
      return 'en が長すぎます。カードを短い文に分けてください。';
    default:
      return '';
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const warn = (msg) => console.warn(inActions ? `::warning::${msg}` : `注意: ${msg}`);

  const voiceId = process.env.POLLY_VOICE_ID || DEFAULT_VOICE_ID;
  const region = process.env.POLLY_REGION || process.env.AWS_REGION || DEFAULT_REGION;
  const hasCredentials = Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) || Boolean(process.env.AWS_PROFILE);
  console.log(`声: ${voiceId}（${ENGINE}）／リージョン: ${region}${dryRun ? '／確認だけ（--dry-run）' : ''}`);

  const synthesize = !dryRun && hasCredentials ? await createPollySynthesizer({ region, voiceId }) : null;
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  await generateAudio({ rootDir, voiceId, synthesize, dryRun, warn });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    const hint = hintFor(err);
    const message = `${err && err.message ? err.message : err}${hint ? `\n${hint}` : ''}`;
    console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${message.replace(/\n/g, '%0A')}` : `エラー: ${message}`);
    process.exitCode = 1;
  });
}
