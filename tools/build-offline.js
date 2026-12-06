#!/usr/bin/env node
// Rebuilds offline.html by inlining style.css and the one-device scripts into the existing page shell.
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rd = f => fs.readFileSync(path.join(root, f), 'utf8');
const page = rd('offline.html');
const css = rd('style.css');
const js = ['local.js', 'scheduler.js', 'engine.js', 'terms.js', 'app.js'].map(rd).join('\n;\n');
if (/<\/script/i.test(js)) throw new Error('A script contains a closing script tag; offline build would break.');
const a = page.indexOf('<style>'), b = page.indexOf('</style>');
const c = page.indexOf('<script>'), d = page.lastIndexOf('</script>');
if (a < 0 || b < a || c < b || d < c) throw new Error('offline.html shell not recognised');
const out = page.slice(0, a) + '<style>\n' + css + '\n' + page.slice(b, c) + '<script>\n' + js + '\n' + page.slice(d);
fs.writeFileSync(path.join(root, 'offline.html'), out);
console.log('offline.html rebuilt (' + out.length + ' bytes)');
