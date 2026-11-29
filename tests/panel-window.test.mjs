import test from 'node:test';
import assert from 'node:assert/strict';

import * as layout from '../src/ui/panel-window.js';
const rect = (left, top, width, height) => ({ left, top, width, height });

test('main window reads the complete visual viewport including offsets', () => {
  const win = { innerWidth: 1200, innerHeight: 900, visualViewport: { offsetLeft: 50, offsetTop: 80, width: 900, height: 700 } };
  assert.deepEqual(layout.readPanelViewport(win), rect(50, 80, 900, 700));
});

test('main window uses the browser viewport when visualViewport is unavailable', () => {
  assert.deepEqual(layout.readPanelViewport({ innerWidth: 390, innerHeight: 844 }), rect(0, 0, 390, 844));
});

class Target {
  listeners = new Map();
  addEventListener(type, handler) { this.listeners.set(type, handler); }
  removeEventListener(type) { this.listeners.delete(type); }
  emit(type, values = {}) { this.listeners.get(type)?.({ button: 0, pointerId: 1, clientX: 5, clientY: 5, target: this, composedPath: () => [this], ...values }); }
}

test('outside dismissal requires a plain complete outside click and respects child dialogs', () => {
  const target = new Target(), panel = {}, inside = { composedPath: () => [panel, target] };
  let closes = 0, child = false;
  const dispose = layout.bindOutsideClose({ target, panel, close: () => closes++, canClose: () => !child });
  const click = () => { target.emit('pointerdown'); target.emit('pointerup'); target.emit('click'); };
  click(); assert.equal(closes, 1);
  target.emit('pointerdown', inside); target.emit('pointerup'); target.emit('click'); assert.equal(closes, 1);
  target.emit('pointerdown'); target.emit('pointerup', inside); target.emit('click', inside); assert.equal(closes, 1);
  target.emit('pointerdown'); target.emit('pointermove', { clientY: 50 }); target.emit('pointerup'); target.emit('click'); assert.equal(closes, 1);
  target.emit('pointerdown'); target.emit('pointercancel'); target.emit('pointerup'); target.emit('click'); assert.equal(closes, 1);
  child = true; click(); assert.equal(closes, 1);
  child = false; click(); assert.equal(closes, 2);
  dispose(); assert.equal(target.listeners.size, 0);
});

test('native dialog backdrop uses coordinates so dialog padding remains internal', () => {
  const target = new Target(); target.getBoundingClientRect = () => rect(30, 40, 300, 500);
  let closes = 0;
  layout.bindOutsideClose({ target, panel: target, nativeDialog: true, close: () => closes++ });
  const click = (x, y) => { for (const type of ['pointerdown', 'pointerup', 'click']) target.emit(type, { clientX: x, clientY: y }); };
  click(35, 45); assert.equal(closes, 0);
  click(5, 5); assert.equal(closes, 1);
});


test('foreign fixed shadow window remains interactive while outside blank dismisses', () => {
  const target = new Target(), ownHost = {}, foreignHost = {}, foreignRoot = { nodeType: 11, host: foreignHost };
  const panel = { getRootNode: () => ({ host: ownHost }), ownerDocument: { defaultView: { getComputedStyle: () => ({ position: 'fixed' }) } } };
  let closes = 0; layout.bindOutsideClose({ target, panel, close: () => closes++ });
  for (const type of ['pointerdown', 'pointerup', 'click']) target.emit(type, { composedPath: () => [foreignRoot, foreignHost, target] });
  assert.equal(closes, 0);
  for (const type of ['pointerdown', 'pointerup', 'click']) target.emit(type);
  assert.equal(closes, 1);
});


test('foreign standard dialogs and popup semantics retain clicks while fixed-body blank still dismisses', () => {
  const target = new Target(), panel = { contains: () => false };
  let closes = 0, blocked = 0;
  layout.bindOutsideClose({ target, panel, close: () => closes++ });
  const click = path => {
    for (const type of ['pointerdown', 'pointerup', 'click']) target.emit(type, { composedPath: () => path,
      preventDefault: () => blocked++, stopImmediatePropagation: () => blocked++ });
  };
  for (const selector of ['button', 'input', 'textarea', 'a[href]', 'label', 'summary', '[role~="button"]', '[tabindex]:not([tabindex="-1"])', 'dialog', 'select', 'input[list]', '[role~="dialog"]', '[role~="alertdialog"]', '[role~="menu"]', '[role~="listbox"]', '[role~="combobox"]', '[aria-haspopup]', '[popover]']) {
    const popup = selector === '[popover]' ? { popover: 'auto', matches: value => value === ':popover-open' }
      : selector === '[aria-haspopup]' ? { getAttribute: name => name === 'aria-haspopup' ? 'menu' : null }
        : { matches: selectors => selectors.split(',').map(value => value.trim()).includes(selector === 'input[list]' ? 'input' : selector) };
    const before = closes;
    click([{}, popup, target]);
    const protectedWindow = ['dialog', '[role~="dialog"]', '[role~="alertdialog"]', '[role~="menu"]', '[role~="listbox"]', '[role~="combobox"]', '[popover]'].includes(selector);
    assert.equal(closes, before + (protectedWindow ? 0 : 1), selector); assert.equal(blocked, 0, selector);
  }
  const beforeBody = closes;
  const fixedBody = { matches: () => false, style: { position: 'fixed' } };
  click([panel, fixedBody, target]); assert.equal(closes, beforeBody, 'own panel remains internal');
  click([fixedBody, target]); assert.equal(closes, beforeBody + 1, 'ordinary fixed ancestors are not foreign popups');
});


test('mobile host input closes without consuming the click, while redirected panel taps stay harmless', () => {
  const target = new Target(), panel = { getBoundingClientRect: () => ({ left: 10, top: 20, width: 370, height: 764 }) };
  let closes = 0, blocked = 0;
  layout.bindOutsideClose({ target, panel, close: () => closes++ });
  const input = { matches: selectors => selectors.split(',').includes('input') };
  for (const type of ['pointerdown', 'pointerup', 'click']) target.emit(type, { composedPath: () => [input, target],
    preventDefault: () => blocked++, stopImmediatePropagation: () => blocked++ });
  assert.equal(closes, 1); assert.equal(blocked, 0, 'host input receives its original click');
  for (const type of ['pointerdown', 'pointerup']) target.emit(type, { clientX: 4, clientY: 400, composedPath: () => [panel, target] });
  target.emit('click', { clientX: 12, clientY: 400, composedPath: () => [panel, target],
    preventDefault: () => blocked++, stopImmediatePropagation: () => blocked++ });
  assert.equal(closes, 2, 'outside physical endpoints remain outside after browser touch adjustment');
  assert.equal(blocked, 2, 'retargeted own-panel action is consumed');
});

function keyboardFixture() {
  const target = new Target(), panel = { getBoundingClientRect: () => rect(10, 20, 370, 220) };
  const textarea = { tagName: 'TEXTAREA', matches: selectors => selectors.split(',').map(item => item.trim()).includes('textarea'), readOnly: false, disabled: false };
  let closes = 0, blocked = 0;
  layout.bindOutsideClose({ target, panel, close: () => closes++ });
  const emit = (type, path, y = 400) => target.emit(type, { clientX: 200, clientY: y, composedPath: () => path,
    preventDefault: () => blocked++, stopImmediatePropagation: () => blocked++ });
  return { target, panel, textarea, emit, counts: () => [closes, blocked] };
}

test('internal SMS textarea keeps its real event path when keyboard layout moves the panel away from the touch coordinates', () => {
  const f = keyboardFixture(), path = [f.textarea, f.panel, f.target];
  for (const type of ['pointerdown', 'pointerup', 'click']) f.emit(type, path);
  assert.deepEqual(f.counts(), [0, 0], 'opening keyboard must preserve the phone and the original input click');
  for (const type of ['pointerdown', 'pointerup', 'click']) f.emit(type, [f.target]);
  assert.deepEqual(f.counts(), [1, 0], 'later actual outside clicks still dismiss');
});

test('an outside-classified gesture cannot consume a final click delivered to the internal editor', () => {
  const f = keyboardFixture();
  f.emit('pointerdown', [f.panel, f.target]); f.emit('pointerup', [f.panel, f.target]);
  f.emit('click', [f.textarea, f.panel, f.target]);
  assert.deepEqual(f.counts(), [0, 0]);
  for (const type of ['pointerdown', 'pointerup', 'click']) f.emit(type, [f.panel, f.target]);
  assert.deepEqual(f.counts(), [1, 2], 'adjusted blank panel edges retain their previous dismissal contract');
});

test('an internal editor pointerup cancels an outside gesture despite stale coordinates', () => {
  const f = keyboardFixture();
  f.emit('pointerdown', [f.target]); f.emit('pointerup', [f.textarea, f.panel, f.target]); f.emit('click', [f.target]);
  assert.deepEqual(f.counts(), [0, 0]);
});

test('text inputs and editable descendants receive keyboard path priority without protecting host textareas or readonly controls', () => {
  for (const type of ['text', 'search', 'email', 'tel', 'url', 'password', 'number', 'contenteditable']) {
    const f = keyboardFixture();
    const editor = type === 'contenteditable' ? { isContentEditable: true } : { tagName: 'INPUT', type, matches: selectors => selectors.split(',').map(item => item.trim()).includes('input') };
    for (const phase of ['pointerdown', 'pointerup', 'click']) f.emit(phase, [{}, editor, f.panel, f.target]);
    assert.deepEqual(f.counts(), [0, 0], type);
    for (const phase of ['pointerdown', 'pointerup', 'click']) f.emit(phase, [f.textarea, f.target]);
    assert.deepEqual(f.counts(), [1, 0], `${type}: host textarea still closes and receives its original click`);
  }
  for (const field of ['readOnly', 'disabled']) {
    const f = keyboardFixture(); f.textarea[field] = true;
    for (const phase of ['pointerdown', 'pointerup', 'click']) f.emit(phase, [f.textarea, f.panel, f.target]);
    assert.deepEqual(f.counts(), [1, 2], field);
  }
});
