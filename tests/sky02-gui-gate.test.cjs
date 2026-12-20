'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { matrix, problems } = require('./sky02-gui-gate.cjs');

function fixture() {
  const baseline = Object.fromEntries(matrix.map(([key]) => [key, 1]));
  const results = Object.fromEntries(matrix.map(([key, pageWidth]) => [
    key, { pageWidth, small: 1, overflow: [], squeezed: [], broken: [], errors: [] }
  ]));
  return [{ checkedScreens: 225, results, failures: [], canvas: {
    offscreenOnAdd: 0, savedBoard: true, added: 6, afterRemove: 5,
    costly: [], requestsDuringEdit: ['GET /rest/v1/studio_jobs?select=*', 'POST /rest/v1/studio_boards?on_conflict=user_id {}'],
    firstNodeStart: ['10px','20px'], firstNodeMoved: ['70px','70px'], afterReload: ['70px','70px'],
  } }, baseline];
}
test('complete mock matrix and correct canvas evidence pass', () => assert.deepEqual(problems(...fixture()), []));
test('partial, mislabeled, or incomplete report fails', () => {
  const [r, b] = fixture();
  delete r.results['home@320:ko']; r.results['unknown@320:ko'] = {};
  assert.match(problems(r,b).join(), /home@320:ko missing/);
  r.checkedScreens = 224; assert.match(problems(r,b).join(), /full 225-screen matrix/);
});
test('missing audited baseline fails', () => {
  const [r,b] = fixture(); delete b['drawer@480:ja'];
  assert.match(problems(r,b).join(), /drawer@480:ja baseline missing/);
});
test('baseline regression and cross-screen errors fail', () => {
  const [r,b] = fixture(); r.results['home@320:ko'].small = 2; r.results['make@390:ja'].broken.push('test image');
  assert.match(problems(r,b).join(), /home@320:ko touch-target regression/);
  assert.match(problems(r,b).join(), /make@390:ja layout, image, or script regression/);
});
test('runner failures fail independently', () => {
  const [r,b] = fixture(); r.failures.push({key:'credits@390:en'}); assert.match(problems(r,b).join(), /screen sweep failed/);
});
test('unexpected canvas action fails even if runner marked no costly requests', () => {
  const [r,b] = fixture(); r.canvas.requestsDuringEdit.push('POST /functions/v1/studio {}');
  assert.match(problems(r,b).join(), /unexpected canvas request/);
});
test('losing draft and missing canvas fail', () => {
  const [r,b] = fixture(); r.canvas.afterReload = r.canvas.firstNodeStart;
  assert.match(problems(r,b).join(), /movement\/reload/);
  r.canvas = null; assert.match(problems(r,b).join(), /assertions failed or missing/);
});

