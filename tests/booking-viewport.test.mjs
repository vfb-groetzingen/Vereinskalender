import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitBookingDialogToVisualViewport } from '../assets/js/booking-viewport.js';

function fixture({ enabled = true, viewport = true } = {}) {
  const visual = Object.assign(new EventTarget(), {offsetTop: 0, offsetLeft: 0, width: 390, height: 800});
  const win = new EventTarget();
  let frameNo = 0;
  const frames = new Map();
  win.visualViewport = viewport ? visual : null;
  win.requestAnimationFrame = (f) => {const id = ++frameNo; frames.set(id, f); return id;};
  win.cancelAnimationFrame = (id) => frames.delete(id);
  const media = {matches: enabled};
  win.matchMedia = () => media;
  const props = new Map();
  const body = {scrollTop: 0, getBoundingClientRect: () => ({top: 50, bottom: 380})};
  const field = {getBoundingClientRect: () => ({top: 350, bottom: 410})};
  body.contains = (el) => el === field;
  const dialog = new EventTarget();
  dialog.querySelector = () => body;
  dialog.contains = (el) => el === field;
  dialog.style = {setProperty: (k,v) => props.set(k,v), removeProperty: (k) => props.delete(k)};
  const doc = {activeElement: field};
  const flush = () => {const entries = [...frames.values()]; frames.clear(); entries.forEach((f) => f());};
  return {win, visual, media, props, body, field, dialog, doc, flush, frames};
}

test('visual viewport resize and pan update dialog position', () => {
  const f = fixture();
  const dispose = fitBookingDialogToVisualViewport(f.dialog, f.win, f.doc);
  f.flush();
  assert.equal(f.props.get('--booking-vp-height'), '800px');
  Object.assign(f.visual, {offsetTop: 42, offsetLeft: 3, width: 370, height: 420});
  f.visual.dispatchEvent(new Event('resize')); f.flush();
  assert.deepEqual([...f.props.values()], ['42px', '3px', '370px', '420px']);
  assert.equal(f.body.scrollTop, 42);
  dispose();
});

test('focus reveals obscured field in form, viewport scroll alone does not recenter', () => {
  const f = fixture();
  const dispose = fitBookingDialogToVisualViewport(f.dialog, f.win, f.doc); f.flush();
  f.dialog.dispatchEvent(new Event('focusin')); f.flush();
  assert.equal(f.body.scrollTop, 42);
  f.visual.dispatchEvent(new Event('scroll')); f.flush();
  assert.equal(f.body.scrollTop, 42);
  dispose();
});

test('desktop layout is unaffected and returns after resizing', () => {
  const f = fixture({enabled:false});
  const dispose = fitBookingDialogToVisualViewport(f.dialog, f.win, f.doc); f.flush();
  assert.equal(f.props.size, 0);
  f.media.matches = true; f.win.dispatchEvent(new Event('resize')); f.flush();
  assert.equal(f.props.get('--booking-vp-height'), '800px');
  f.media.matches = false; f.win.dispatchEvent(new Event('resize')); f.flush();
  assert.equal(f.props.size, 0);
  dispose();
});

test('closing or replacing a dialog removes listeners, pending work and styles', () => {
  const f = fixture();
  const dispose = fitBookingDialogToVisualViewport(f.dialog, f.win, f.doc); f.flush();
  f.visual.dispatchEvent(new Event('resize'));
  assert.equal(f.frames.size, 1);
  dispose(); dispose();
  assert.equal(f.frames.size, 0);
  assert.equal(f.props.size, 0);
  f.visual.dispatchEvent(new Event('resize')); f.flush();
  assert.equal(f.props.size, 0);
});

test('works without visualViewport', () => {
  const f = fixture({viewport:false});
  assert.doesNotThrow(() => fitBookingDialogToVisualViewport(f.dialog, f.win, f.doc)());
  assert.equal(f.props.size, 0);
});
