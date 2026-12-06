#!/usr/bin/env node
// Run before every push: stamps a new build version into version.json, index.html and live/index.html
// (meta tag + ?v= on every local script/style), syncs the shared files into live/, and rebuilds offline.html.
//   node tools/bump-version.js                 keep the current notice
//   node tools/bump-version.js --message "Short note"   set a maintenance notice (shown, dismissible)
//   node tools/bump-version.js --clear-message
'use strict';
const fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.join(__dirname, '..');
const rd = f => fs.readFileSync(path.join(root, f), 'utf8'), wr = (f, t) => fs.writeFileSync(path.join(root, f), t);
const args = process.argv.slice(2);
let cur = {}; try { cur = JSON.parse(rd('version.json')); } catch (e) { }
let version = String(Math.floor(Date.now() / 1000));
if (version === String(cur.version)) version = String(+version + 1);
const out = { version };
const mi = args.indexOf('--message');
if (mi >= 0 && args[mi + 1]) out.message = args[mi + 1].slice(0, 300);
else if (!args.includes('--clear-message') && cur.message) out.message = cur.message;
// shared files live at the root; /live/ carries its own copy
for (const f of ['scheduler.js', 'engine.js', 'app.js', 'style.css', 'terms.js', 'update.js']) wr('live/' + f, rd(f));
for (const page of ['index.html', 'live/index.html']) {
  let t = rd(page);
  t = t.replace(/(<meta name="pz-build" content=")[^"]*(")/, '$1' + version + '$2');
  t = t.replace(/(\.(?:js|css|svg))\?v=[0-9A-Za-z.]+/g, '$1?v=' + version);
  t = t.replace(/(src|href)="((?!https?:|data:|#|\.\.\/|vendor\/)[^"?]+\.(?:js|css|svg))"/g, '$1="$2?v=' + version + '"');
  wr(page, t);
}
wr('version.json', JSON.stringify(out) + '\n');
cp.execFileSync('node', [path.join(__dirname, 'build-offline.js')], { stdio: 'inherit' });
console.log('version ' + version + (out.message ? ' (notice: ' + out.message + ')' : ''));
