#!/usr/bin/env node
// 環境変数 APP_PASSWORD があれば、画面の鍵に使う auth.json を書き出す。
// 書くのはパスワードから作ったハッシュだけで、パスワードそのものは書かない。
//
//   APP_PASSWORD=... node scripts/make-auth.mjs _site/auth.json
//
// これは画面に鍵をかけるだけの仕組み。cards.json と音声のファイルは、URL を知っていれば読める。

import { pbkdf2Sync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The salt is fixed so the hash stays the same across deploys; otherwise every
// deploy would ask for the password again. app.js reads salt and iterations from auth.json.
export const SALT = 'eikaiwa-phrases:v1';
export const ITERATIONS = 200000;

export function passwordHash(password, salt = SALT, iterations = ITERATIONS) {
  return pbkdf2Sync(password.trim().normalize('NFC'), salt, iterations, 32, 'sha256').toString('hex');
}

export function writeAuth(outFile, password) {
  if (!password || !password.trim()) return false;
  const auth = { v: 1, salt: SALT, iterations: ITERATIONS, hash: passwordHash(password) };
  writeFileSync(outFile, `${JSON.stringify(auth)}\n`);
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const outFile = process.argv[2];
  if (!outFile) {
    console.error('使い方: APP_PASSWORD=... node scripts/make-auth.mjs <書き出すファイル>');
    process.exitCode = 1;
  } else if (writeAuth(outFile, process.env.APP_PASSWORD || '')) {
    console.log('パスワードを設定しました。');
  } else {
    console.log('APP_PASSWORD がないため、パスワードなしで公開します。');
  }
}
