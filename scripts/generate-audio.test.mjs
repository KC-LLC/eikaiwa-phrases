import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, unlink, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { MAX_CHUNK_CHARS, audioHash, chunkText, encodeMp3, extraKey, generateAudio, parseCards, parseDialogues, sentenceKey, speechText, splitSentences } from './generate-audio.mjs';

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

test('splitSentences breaks at sentence ends but not at abbreviations or decimals', () => {
  assert.deepEqual(splitSentences('This is our third time in Japan. Last time we went to Kyoto.'), [
    'This is our third time in Japan.',
    'Last time we went to Kyoto.',
  ]);
  assert.deepEqual(splitSentences('Great! Shall we start? Yes.'), ['Great!', 'Shall we start?', 'Yes.']);
  assert.deepEqual(splitSentences('Which area are you interested in?'), ['Which area are you interested in?']);
  assert.deepEqual(splitSentences('This is Mr. Sato. He is the owner.'), ['This is Mr. Sato.', 'He is the owner.']);
  assert.deepEqual(splitSentences('It costs 3.5 million yen. Is that OK?'), ['It costs 3.5 million yen.', 'Is that OK?']);
  assert.deepEqual(splitSentences('We open at 9 a.m. on weekdays.'), ['We open at 9 a.m. on weekdays.']);
  assert.deepEqual(splitSentences('She said "No." Then she left.'), ['She said "No."', 'Then she left.']);
  assert.deepEqual(splitSentences('  Hello.   Goodbye.  '), ['Hello.', 'Goodbye.']);
  assert.deepEqual(splitSentences(''), []);
});

test('a card with two or more sentences also gets one mp3 per sentence', async () => {
  await writeCards([card('a-1', 'Good morning.'), card('b-1', 'Hello there. How are you? Fine.')]);
  const result = await run();
  assert.deepEqual(result.created.sort(), ['a-1', 'b-1', 'b-1.s1', 'b-1.s2', 'b-1.s3']);
  assert.deepEqual(await mp3s(), ['a-1.mp3', 'b-1.mp3', 'b-1.s1.mp3', 'b-1.s2.mp3', 'b-1.s3.mp3']);
  assert.equal(await readFile(path.join(root, 'audio', 'b-1.mp3'), 'utf8'), 'mp3:Hello there. How are you? Fine.');
  assert.equal(await readFile(path.join(root, 'audio', `${sentenceKey('b-1', 2)}.mp3`), 'utf8'), 'mp3:How are you?');
  const manifest = await readManifest();
  assert.equal(manifest['b-1.s2'].hash, audioHash('How are you?', 'af_heart'));
  assert.equal(manifest['a-1.s1'], undefined);

  calls = [];
  assert.deepEqual(await run(), { created: [], deleted: [], manifestChanged: false });
  assert.deepEqual(calls, []);
});

test('editing one sentence regenerates the whole card and that sentence only; dropping to one sentence deletes the per-sentence mp3s', async () => {
  await writeCards([card('b-1', 'Hello there. How are you?')]);
  await run();
  calls = [];
  await writeCards([card('b-1', 'Hello there. How have you been?')]);
  let result = await run();
  assert.deepEqual(result.created.sort(), ['b-1', 'b-1.s2']);
  assert.deepEqual(calls.sort(), ['Hello there. How have you been?', 'How have you been?']);

  await writeCards([card('b-1', 'Hello there.')]);
  result = await run();
  assert.deepEqual(result.deleted, ['b-1.s1.mp3', 'b-1.s2.mp3']);
  assert.deepEqual(await mp3s(), ['b-1.mp3']);
  assert.deepEqual(Object.keys(await readManifest()), ['b-1']);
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
  assert.deepEqual(cards, [{ id: 'b-1', en: 'Hi.', examples: [] }, { id: 'a-1', en: 'Yo.', examples: [] }]);
});

test('a missing or malformed sounds only warns and the card still gets audio', async () => {
  const warnings = [];
  const warn = (m) => warnings.push(m);
  const cards = parseCards(
    JSON.stringify([
      { ...card('a-1', 'Hi.'), sounds: ['Hi → ハイ'] },
      card('b-1', 'Yo.'),
      { ...card('c-1', 'Hey.'), sounds: 'Hey → ヘイ' },
      { ...card('d-1', 'Oh.'), sounds: ['  '] },
    ]),
    { warn },
  );
  assert.deepEqual(cards.map((c) => c.id), ['a-1', 'b-1', 'c-1', 'd-1']);
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /b-1.*英音法の説明（sounds）がありません/);
  assert.match(warnings[1], /c-1.*文字列の配列/);
  assert.match(warnings[2], /d-1.*英音法の説明（sounds）がありません/);

  await writeCards([card('a-1', 'Hello.')]);
  const seen = [];
  const result = await run({ warn: (m) => seen.push(m) });
  assert.deepEqual(result.created, ['a-1']);
  assert.match(seen.join('\n'), /a-1.*英音法の説明（sounds）がありません/);
});

test('cards.json in the repository is valid', async () => {
  const text = await readFile(new URL('../cards.json', import.meta.url), 'utf8');
  assert.ok(parseCards(text).length > 0);
});

// ---------- dialogues ----------

const dialogue = (id, lines, extra = {}) => ({ id, title: 'テスト', me: 'me', lines, ...extra });
const line = (speaker, en) => ({ speaker, en, ja: 'テスト' });
async function writeDialogues(list) {
  await writeFile(path.join(root, 'dialogues.json'), JSON.stringify(list, null, 2));
}
const dialogueMp3s = async () => (await readdir(path.join(root, 'audio', 'dialogues'))).filter((f) => f.endsWith('.mp3')).sort();
const readDialogueManifest = async () => JSON.parse(await readFile(path.join(root, 'audio', 'dialogues', 'manifest.json'), 'utf8'));

test('a dialogue line with two or more sentences also gets one mp3 per sentence, in the speaker\'s voice', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await writeDialogues([dialogue('talk-1', [line('me', 'Hi.'), line('teacher', 'Hello there. How are you?')], { voices: { teacher: 'af_bella' } })]);
  const voicesUsed = {};
  const synth = async (text, voice) => {
    voicesUsed[text] = voice;
    return Buffer.from(`mp3:${text}`);
  };
  const result = await run({ synthesize: synth });
  assert.deepEqual(result.created.sort(), ['a-1', 'dialogues/talk-1-1', 'dialogues/talk-1-2', 'dialogues/talk-1-2.s1', 'dialogues/talk-1-2.s2']);
  assert.deepEqual(await dialogueMp3s(), ['talk-1-1.mp3', 'talk-1-2.mp3', 'talk-1-2.s1.mp3', 'talk-1-2.s2.mp3']);
  assert.equal(voicesUsed['How are you?'], 'af_bella');
  assert.equal((await readDialogueManifest())['talk-1-2.s2'].hash, audioHash('How are you?', 'af_bella'));
  assert.deepEqual(await mp3s(), ['a-1.mp3']);

  await writeDialogues([dialogue('talk-1', [line('me', 'Hi.'), line('teacher', 'Hello there.')], { voices: { teacher: 'af_bella' } })]);
  const second = await run({ synthesize: synth });
  assert.deepEqual(second.deleted, ['dialogues/talk-1-2.s1.mp3', 'dialogues/talk-1-2.s2.mp3']);
  assert.deepEqual(await dialogueMp3s(), ['talk-1-1.mp3', 'talk-1-2.mp3']);
});

test('dialogue lines go to audio/dialogues with their own manifest, one voice per speaker', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await writeDialogues([dialogue('talk-1', [line('me', 'Hi.'), line('teacher', 'Hello there.')], { voices: { teacher: 'af_bella' } })]);
  const voicesUsed = [];
  const synth = async (text, voice) => {
    voicesUsed.push(`${voice}:${text}`);
    return Buffer.from(`mp3:${text}`);
  };
  const result = await run({ synthesize: synth });
  assert.deepEqual(result.created.sort(), ['a-1', 'dialogues/talk-1-1', 'dialogues/talk-1-2']);
  assert.deepEqual(await dialogueMp3s(), ['talk-1-1.mp3', 'talk-1-2.mp3']);
  assert.deepEqual(voicesUsed.sort(), ['af_bella:Hello there.', 'af_heart:Good morning.', 'af_heart:Hi.']);
  const manifest = await readDialogueManifest();
  assert.equal(manifest['talk-1-2'].hash, audioHash('Hello there.', 'af_bella'));
  assert.deepEqual(Object.keys(await readManifest()), ['a-1']);
});

test('card syncing never deletes dialogue audio, and dialogue changes only touch dialogue audio', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await writeDialogues([dialogue('talk-1', [line('me', 'Hi.'), line('teacher', 'Hello.')])]);
  await run();
  calls = [];
  const again = await run();
  assert.deepEqual(again.created, []);
  assert.deepEqual(again.deleted, []);
  await writeDialogues([dialogue('talk-1', [line('me', 'Hi there.')])]);
  const result = await run();
  assert.deepEqual(calls, ['Hi there.']);
  assert.deepEqual(result.deleted, ['dialogues/talk-1-2.mp3']);
  assert.deepEqual(await mp3s(), ['a-1.mp3']);
  assert.deepEqual(await dialogueMp3s(), ['talk-1-1.mp3']);
});

test('no dialogues.json means no dialogue audio and no error', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await run();
  await assert.rejects(readdir(path.join(root, 'audio', 'dialogues')), { code: 'ENOENT' });
});

test('every voice is checked before anything is generated', async () => {
  await writeCards([card('a-1', 'Good morning.')]);
  await writeDialogues([dialogue('talk-1', [line('me', 'Hi.')], { voices: { me: 'zz_nobody' } })]);
  const synth = async (text) => {
    calls.push(text);
    return Buffer.from('x');
  };
  synth.checkVoices = async (voices) => {
    if (voices.includes('zz_nobody')) throw new Error('声「zz_nobody」はありません。');
  };
  await assert.rejects(run({ synthesize: synth }), /zz_nobody/);
  assert.deepEqual(calls, []);
});

test('parseDialogues rejects broken files with every problem listed', () => {
  assert.throws(() => parseDialogues('[{"id": "x",}]'), /dialogues\.json が JSON として読めません/);
  assert.throws(() => parseDialogues('{}'), /配列/);
  const bad = JSON.stringify([
    dialogue('t-1', [line('me', 'Hi.')]),
    dialogue('t-1', [line('me', 'Hi.')]),
    { id: 'bad id', title: '', me: '', lines: [] },
    dialogue('t-3', [line('teacher', ''), line('teacher', 'word '.repeat(70))], { voices: { teacher: 'Bad Voice' } }),
  ]);
  assert.throws(() => parseDialogues(bad), (err) => {
    for (const re of [/同じ id の会話/, /半角英数字/, /title がありません/, /me（自分の話者の名前）がありません/, /lines にセリフがありません/, /en が空/, /1文が長すぎます/, /声の名前が正しくありません/, /me の「me」のセリフがありません/]) {
      assert.match(err.message, re);
    }
    return true;
  });
});

test('dialogue lines without sounds are listed in one warning per dialogue', () => {
  const warnings = [];
  const lines = [{ ...line('me', 'Hi.'), sounds: ['Hi → ハイ'] }, line('you', 'Hello.'), { ...line('me', 'Bye.'), sounds: [1] }, line('you', 'See you.')];
  const list = parseDialogues(JSON.stringify([dialogue('talk', lines)]), { warn: (m) => warnings.push(m) });
  assert.equal(list[0].lines.length, 4);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /talk.*3行目：sounds は文字列の配列/);
  assert.match(warnings[1], /talk.*2・4行目：英音法の説明（sounds）がありません/);
});

test('dialogues.json in the repository is valid', async () => {
  const text = await readFile(new URL('../dialogues.json', import.meta.url), 'utf8');
  assert.ok(parseDialogues(text).length > 0);
});

test('speechText leaves out the placeholders and extraKey never looks like an id', () => {
  assert.equal(speechText('go easy on ~'), 'go easy on');
  assert.equal(speechText('〜 on the side…'), 'on the side');
  assert.equal(speechText('What does "escrow" mean?'), 'What does "escrow" mean?');
  assert.equal(speechText(' ~ '), '');
  assert.equal(extraKey('a-1', 'w', 3), 'a-1.w3');
});

test('the example of each chunk gets its own mp3, numbered by its place in chunks', async () => {
  await writeCards([{
    ...card('a-1', 'Could you say that again?'),
    chunks: ['Could you ...?', { en: 'say ... again', ja: 'もう一度言う', ex: 'Please say it again. Slowly.' }, { en: 'no example' }, { ex: 'A chunk without en is not shown.' }],
  }]);
  const result = await run();
  // One mp3 for the whole example even when it has two sentences.
  assert.deepEqual(result.created.sort(), ['a-1', 'a-1.c2']);
  assert.deepEqual(await mp3s(), ['a-1.c2.mp3', 'a-1.mp3']);
  assert.deepEqual(calls.sort(), ['Could you say that again?', 'Please say it again. Slowly.']);
  assert.equal((await readManifest())['a-1.c2'].hash, audioHash('Please say it again. Slowly.', 'af_heart'));

  // Taking the example away deletes its mp3.
  await writeCards([card('a-1', 'Could you say that again?')]);
  const again = await run();
  assert.deepEqual(again.deleted, ['a-1.c2.mp3']);
  assert.deepEqual(await mp3s(), ['a-1.mp3']);
});

test('the words of a dialogue and their examples get mp3s in the card voice', async () => {
  await writeCards([card('a-1', 'Hello.')]);
  await writeFile(path.join(root, 'dialogues.json'), JSON.stringify([{
    id: 'talk-1',
    title: 'テスト',
    me: '自分',
    lines: [{ speaker: '相手', en: 'Hi.', ja: 'やあ', sounds: ['x'] }, { speaker: '自分', en: 'Hello.', ja: 'こんにちは', sounds: ['x'] }],
    words: [
      { en: 'go easy on ~', ja: '手加減する', ex: 'Please go easy on me.', exJa: 'お手柔らかに' },
      { en: 'skipped', ex: 'No ja, so the app does not show it.' },
      { en: 'picky', ja: '好みにうるさい' },
    ],
  }]));
  const seen = [];
  const result = await run({ synthesize: async (text, voice) => { seen.push([text, voice]); return Buffer.from(text); } });
  assert.deepEqual(result.created.filter((k) => k.includes('.')).sort(), ['dialogues/talk-1.w1', 'dialogues/talk-1.w3', 'dialogues/talk-1.x1']);
  assert.deepEqual(seen.filter(([t]) => !['Hi.', 'Hello.'].includes(t)).sort(), [['Please go easy on me.', 'af_heart'], ['go easy on', 'af_heart'], ['picky', 'af_heart']]);
  const files = (await readdir(path.join(root, 'audio', 'dialogues'))).filter((f) => f.endsWith('.mp3')).sort();
  assert.deepEqual(files, ['talk-1-1.mp3', 'talk-1-2.mp3', 'talk-1.w1.mp3', 'talk-1.w3.mp3', 'talk-1.x1.mp3']);

  // Nothing to do on the second run.
  const again = await run();
  assert.deepEqual([again.created, again.deleted, again.manifestChanged], [[], [], false]);
});
