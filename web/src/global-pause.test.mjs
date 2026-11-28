import test from 'node:test';
import assert from 'node:assert/strict';
import { getGlobalPauseAction, getGlobalPausePresentation } from './global-pause.mjs';

test('global pause control is hidden from admin and reader roles', () => {
  for (const role of ['admin', 'reader', null]) {
    const view = getGlobalPausePresentation({ role, state: { collectionPaused: false, version: 0 } });
    assert.equal(view.visible, false);
  }
});

test('owner sees loading state and cannot submit while settings are loading', () => {
  const view = getGlobalPausePresentation({ role: 'owner', loading: true });
  assert.equal(view.visible, true);
  assert.equal(view.disabled, true);
  assert.match(view.label, /بررسی/);
});

test('settings failure exposes retry without presenting a successful pause state', () => {
  const view = getGlobalPausePresentation({ role: 'owner', error: '503 Service Unavailable' });
  assert.equal(view.visible, true);
  assert.equal(view.disabled, false);
  assert.equal(view.label, 'تلاش مجدد');
  assert.match(view.status, /503/);
});

test('account deletion locks the pause control and prevents pause/resume actions', () => {
  const state = { collectionPaused: false, deletionRequested: true, version: 4 };
  const view = getGlobalPausePresentation({ role: 'owner', state });
  assert.equal(view.disabled, true);
  assert.equal(getGlobalPauseAction(state), null);
});

test('pause and resume confirmations carry the optimistic version', () => {
  const pause = getGlobalPauseAction({ collectionPaused: false, version: 7 });
  assert.equal(pause.collectionPaused, true);
  assert.equal(pause.expectedVersion, 7);
  assert.match(pause.confirmationMessage, /متوقف/);
  const resume = getGlobalPauseAction({ collectionPaused: true, version: 8 });
  assert.equal(resume.collectionPaused, false);
  assert.equal(resume.expectedVersion, 8);
  assert.match(resume.confirmationMessage, /احراز هویت تازه/);
});
