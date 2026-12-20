#!/usr/bin/env node
'use strict';
const fs = require('node:fs');

const widths = [320, 360, 390, 430, 480];
const langs = ['ko', 'en', 'ja', 'zh', 'es'];
const screens = ['home', 'drawer', 'make', 'video', 'jobs', 'jobsGuest', 'canvas', 'credits', 'settings'];
const matrix = screens.flatMap(screen => widths.flatMap(width => langs.map(lang => [screen + '@' + width + ':' + lang, width])));
const empty = value => Array.isArray(value) && value.length === 0;
const count = value => Number.isSafeInteger(value) && value >= 0;

function problems(report, baseline) {
  const errors = [];
  if (!report || !report.results || !baseline) return ['report or baseline missing'];
  if (report.checkedScreens !== matrix.length || Object.keys(report.results).length !== matrix.length)
    errors.push('full 225-screen matrix required');
  if (!empty(report.failures)) errors.push('screen sweep failed or missing failures');
  for (const [key, width] of matrix) {
    const r = report.results[key], limit = baseline[key];
    if (!r) { errors.push(key + ' missing'); continue; }
    if (!count(limit)) errors.push(key + ' baseline missing');
    if (!count(r.small) || r.small > limit) errors.push(key + ' touch-target regression');
    if (!count(r.pageWidth) || r.pageWidth === 0 || r.pageWidth > width + 1 ||
        !['overflow','squeezed','broken','errors'].every(field => empty(r[field])))
      errors.push(key + ' layout, image, or script regression');
  }
  const c = report.canvas;
  if (!c || c.offscreenOnAdd !== 0 || c.savedBoard !== true || !count(c.added) ||
      c.added < 2 || c.afterRemove !== c.added - 1 || !Array.isArray(c.requestsDuringEdit) ||
      !empty(c.costly)) errors.push('canvas interaction assertions failed or missing');
  else {
    const allowed = /^(GET \/rest\/v1\/studio_(jobs|boards)|POST \/rest\/v1\/studio_boards|GET \/functions\/v1\/studio)(?=[?\s]|$)/;
    if (!c.requestsDuringEdit.every(req => typeof req === 'string' && allowed.test(req)))
      errors.push('unexpected canvas request');
    if (!c.requestsDuringEdit.some(req => /^POST \/rest\/v1\/studio_boards(?=[?\s]|$)/.test(req)))
      errors.push('canvas save request missing');
    const validPosition = p => Array.isArray(p) && p.length === 2 && p.every(v => typeof v === 'string' && v.length > 0);
    const equalPosition = (a,b) => a[0] === b[0] && a[1] === b[1];
    if (![c.firstNodeStart,c.firstNodeMoved,c.afterReload].every(validPosition) ||
        equalPosition(c.firstNodeStart,c.firstNodeMoved) || !equalPosition(c.firstNodeMoved,c.afterReload))
      errors.push('canvas movement/reload assertions failed or missing');
  }
  return errors;
}

function cli(args) {
  try {
    if (args.length !== 2) throw new Error('usage: node tests/sky02-gui-gate.cjs <report.json> <tracked gui-baseline.json>');
    const [report, baseline] = args.map(file => JSON.parse(fs.readFileSync(file, 'utf8')));
    const errors = problems(report, baseline);
    if (errors.length) {
      console.error(errors.slice(0,20).join('\n') + (errors.length > 20 ? '\n… ' + errors.length + ' total' : ''));
      return 1;
    }
    console.log('SKY-02 mock browser gate: 225 screens + canvas; not a phone, live backend, or launch sign-off.');
    return 0;
  } catch (e) {
    console.error(e.message);
    return 2;
  }
}
module.exports = { matrix, problems, cli };
if (require.main === module) process.exitCode = cli(process.argv.slice(2));

