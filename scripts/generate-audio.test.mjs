import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { MAX_CHUNK_CHARS, audioHash, chunkText, encodeMp3, generateAudio, parseCards } from './generate-audio.mjs';

let root;
let calls;

const card = (id, en) => ({ id, scene: 'intro', type: 'speak', ja: 'テスト', en });
const fakeSynth = async (text) => {
  calls.push(text);
  return Buffer.from(`mp3:${text}`);
};
const quiet = { log: () => {}, warn: () => {} };

async function writeCards(list) {
  await writeFile(path.join(root, 'cards.json'), JSON.stringify(list, null, 2));
}
const readManifestText = () => readFile(path.join(root, 'audio', 'manifest.json'), 'utf8');
const readManifest = async () => JSON.parse(await readManifestText());
const mp3s = async () => (await readdir(path.join(root, 'audio'))).filter((f) => f.endsWith('.mp3')).sort();
const run = (opts = {}) => generateAudio({ rootDir: root, synthesize: fakeSynth, voiceId: 'af_heart', ...quiet, ...opts });

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'eikaiwa-audio-'));
  calls = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

test('first run creates every mp3 and a sorted manifest', async () => {
  await writeCards([card('b-1', 'Hello.'), card('a-1', 'Good morning.')]);
  const result = await run();
  assert.deepEqual(result.created.sort(), ['a-1', 'b-1']);
  assert.deepEqual(await mp3s(), ['a-1.mp3', 'b-1.mp3']);
  assert.equal(await readFile(path.join(root, 'audio', 'b-1.mp3'), 'utf8'), 'mp3:Hello.');
  const manifest = await readManifest();
  assert.deepEqual(Object.keys(manifest), ['a-1', 'b-1']);
  assert.equal(manifest['b-1'].hash, audioHash('Hello.', 'af_heart'));
});

test('a second run with no changes does nothing and keeps the manifest byte-identical', async () => {
  await writeCards([card('a-1', 'Good morning.'), card('b-1', 'Hello.')]);
  await run();
  const before = await readManifestText();
  calls = [];
  const result = await run();
  assert.deepEqual(calls, []);
  assert.deepEqual(result, { created: [], deleted: [], manifestChanged: false });
  assert.equal(await readManifestText(), before);
});

test('nothing to do means the synthesizer is never needed', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await run();
  const result = await run({ synthesize: null });
  assert.deepEqual(result.created, []);
});

test('changing en regenerates only that card', async () => {
  await writeCards([card('a-1', 'Good morning.'), card('b-1', 'Hello.')]);
  await run();
  calls = [];
  await writeCards([card('a-1', 'Good afternoon.'), card('b-1', 'Hello.')]);
  const result = await run();
  assert.deepEqual(result.created, ['a-1']);
  assert.deepEqual(calls, ['Good afternoon.']);
  assert.equal((await readManifest())['a-1'].hash, audioHash('Good afternoon.', 'af_heart'));
});

test('removing a card deletes its mp3 and manifest entry', async () => {
  await writeCards([card('a-1', 'Good morning.'), card('b-1', 'Hello.')]);
  await run();
  await writeCards([card('a-1', 'Good morning.')]);
  const result = await run();
  assert.deepEqual(result.deleted, ['b-1.mp3']);
  assert.deepEqual(await mp3s(), ['a-1.mp3']);
  assert.deepEqual(Object.keys(await readManifest()), ['a-1']);
});

test('changing the voice regenerates every card', async () => {
  await writeCards([card('a-1', 'Good morning.'), card('b-1', 'Hello.')]);
  await run();
  calls = [];
  const result = await run({ voiceId: 'am_michael' });
  assert.deepEqual(result.created.sort(), ['a-1', 'b-1']);
  assert.equal(calls.length, 2);
  assert.equal((await readManifest())['a-1'].hash, audioHash('Good morning.', 'am_michael'));
});

test('the hash also changes with the model', () => {
  assert.notEqual(audioHash('Hi.', 'af_heart'), audioHash('Hi.', 'af_heart', 'some-other-model@fp32'));
});

test('a deleted mp3 is made again', async () => {
  await writeCards([card('a-1', 'Good morning.'), card('b-1', 'Hello.')]);
  await run();
  await unlink(path.join(root, 'audio', 'b-1.mp3'));
  calls = [];
  const result = await run();
  assert.deepEqual(result.created, ['b-1']);
  assert.deepEqual(calls, ['Hello.']);
});

test('--dry-run writes nothing and needs no synthesizer', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  const result = await run({ dryRun: true, synthesize: null });
  assert.deepEqual(result.created, ['a-1']);
  await assert.rejects(readManifestText(), { code: 'ENOENT' });
});

test('an mp3 left over from a removed card is deleted even without a manifest entry', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await mkdir(path.join(root, 'audio'), { recursive: true });
  await writeFile(path.join(root, 'audio', 'old-9.mp3'), 'x');
  const result = await run();
  assert.deepEqual(result.deleted, ['old-9.mp3']);
  assert.deepEqual(await mp3s(), ['a-1.mp3']);
});

test('a synthesis error fails the run instead of skipping the card', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  const failing = async () => {
    throw new Error('model download failed');
  };
  await assert.rejects(run({ synthesize: failing }), /model download failed/);
  await assert.rejects(run({ synthesize: null }), /synthesize/);
});

test('short text is read in one piece; long text is split at sentence ends', () => {
  assert.deepEqual(chunkText('Hello there. How are you?'), ['Hello there. How are you?']);
  const sentence = 'If you have any questions about the costs, please feel free to ask me at any time.';
  const long = Array(8).fill(sentence).join(' ');
  const chunks = chunkText(long);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((c) => c.length <= MAX_CHUNK_CHARS));
  assert.equal(chunks.join(' '), long);
});

test('encodeMp3 produces mp3 frames', () => {
  const rate = 24000;
  const samples = new Float32Array(rate / 2).map((_, i) => 0.3 * Math.sin((2 * Math.PI * 440 * i) / rate));
  const mp3 = encodeMp3(samples, rate);
  assert.ok(mp3.length > 1000);
  assert.equal(mp3[0], 0xff);
  assert.equal(mp3[1] & 0xe0, 0xe0);
});

test('parseCards rejects broken JSON, duplicate ids, unsafe ids, empty en and over-long sentences', () => {
  assert.throws(() => parseCards('[{"id": "a-1",}]'), /JSON として読めません/);
  assert.throws(() => parseCards('{}'), /配列/);
  const bad = JSON.stringify([card('a-1', 'x'), card('a-1', 'y'), card('../etc', 'z'), card('c-1', ' '), card('d-1', 'word '.repeat(70))]);
  assert.throws(() => parseCards(bad), (err) => {
    assert.match(err.message, /同じ id/);
    assert.match(err.message, /半角英数字/);
    assert.match(err.message, /en が空/);
    assert.match(err.message, /1文が長すぎます/);
    return true;
  });
});

test('parseCards ignores unknown fields and keeps the order', () => {
  const cards = parseCards(JSON.stringify([{ ...card('b-1', 'Hi.'), extra: 1 }, card('a-1', 'Yo.')]));
  assert.deepEqual(cards, [{ id: 'b-1', en: 'Hi.' }, { id: 'a-1', en: 'Yo.' }]);
});

test('cards.json in the repository is valid', async () => {
  const text = await readFile(new URL('../cards.json', import.meta.url), 'utf8');
  assert.ok(parseCards(text).length > 0);
});
