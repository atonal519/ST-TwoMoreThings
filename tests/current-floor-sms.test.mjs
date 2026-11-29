import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from './harness.mjs';
import { createPhoneStore } from '../src/store.js';
import { createContextReader } from '../src/context.js';
import { createApiSettings, createModelClient } from '../src/api.js';
import { createMessageService } from '../src/messages.js';
import { createGroupService } from '../src/groups.js';
import { readPhoneContext } from '../src/phone-context.js';
import { readTimeline } from '../src/timeline.js';

function fixture(hostKind = 'native') {
  const h = createHarness({ hostKind, messages: [
    { mes: '较早正文。<!-- SDC-end | date=2031/4/8 | time=09:00 -->', is_user: false },
    { mes: '当前正文。<!-- SDC-end | date=2031/4/8 | time=10:00 -->', is_user: false },
  ], settings: { pocketPhone: { apiSourceRef: { kind: 'shared-preset', presetId: 'fixture' } }, 'schedule-planner': { apiPresets: [{ id: 'fixture', url: 'https://example.invalid/v1', key: 'synthetic', model: 'synthetic' }] } }, metadata: { pocketPhone: {
    contacts: [{ id: 'a', name: '甲' }, { id: 'alias', name: '甲的小号', identityOwnerId: 'a' }, { id: 'b', name: '乙' }, { id: 'c', name: '丙' }],
    groups: [{ id: 'own', name: '本群', memberIds: ['a', 'b'], userIsMember: true }, { id: 'other', name: '另一个群', memberIds: ['alias', 'b'], userIsMember: true }, { id: 'one', name: '仅甲群', memberIds: ['a', 'c'], userIsMember: false }],
    conversations: {}, social: { posts: [{ id: 'public', authorId: 'b', text: 'PUBLIC_STILL_AVAILABLE', comments: [] }], npcs: [], feedIds: [] }, forum: { posts: [{ id: 'excluded-forum', author: '匿名', content: 'FORUM_STILL_EXCLUDED' }] },
  } } });
  const target = h.host.captureChat(), store = createPhoneStore({ target }), batch = readTimeline(target.messages), past = readTimeline(target.messages, 1), reroll = { key: '[1,"2031/4/8","09:30"]' };
  const row = (id, text, stamp = batch, scope = ['a', 'b', '@user'], extra = {}) => ({ id, role: 'assistant', speakerId: 'a', text, batch: stamp, knownToIds: scope, ...extra });
  const state = store.read();
  state.conversations.a = [row('own-private-old', 'OWN_PRIVATE_PAST', past), row('own-private-now', 'OWN_PRIVATE_NOW')];
  state.conversations.alias = [row('alias-old', 'OTHER_PRIVATE_PAST', past), row('alias-now', 'OTHER_PRIVATE_NOW')];
  state.conversations.own = [row('own-group-old', 'OWN_GROUP_PAST', past), row('own-group-now', 'OWN_GROUP_NOW')];
  state.conversations.other = [
    ...Array.from({ length: 80 }, (_, index) => row(`past-${index}`, `OTHER_GROUP_PAST_${index}`, past)),
    row('legacy-batch', 'LEGACY_BATCH', undefined), row('old-reroll', 'OLD_REROLL', reroll),
    row('current-base', 'CURRENT_BASE', batch, ['alias', 'b', '@user']),
    row('visible-quote', 'CURRENT_QUOTE', batch, ['a', 'b'], { replyToId: 'current-base' }),
    row('past-quote', 'CURRENT_QUOTES_PAST', batch, ['a', 'b'], { replyToId: 'past-0' }),
    row('private-a', 'CURRENT_ONLY_A', batch, ['a']),
    row('private-b', 'CURRENT_ONLY_B', batch, ['b']),
    row('restricted-quote', 'CURRENT_QUOTES_RESTRICTED', batch, ['a', 'b'], { replyToId: 'private-b' }),
    row('legacy-scope', 'CURRENT_LEGACY_SCOPE'),
  ];
  delete state.conversations.other.find(row => row.id === 'legacy-batch').batch;
  delete state.conversations.other.find(row => row.id === 'legacy-scope').knownToIds;
  state.conversations.one = [row('one-now', 'CURRENT_OTHER_GROUP_A', batch, ['a', 'c'])];
  const scans = []; target.readWorldInfo = async request => { scans.push(request); return ''; };
  const reader = createContextReader({ target, store, qqjBridgeProvider: () => null });
  return { h, target, store, batch, past, reader, scans, row };
}
const messages = input => input.phoneContext.filter(row => row.source.app === 'messages');
const forbidden = /OTHER_GROUP_PAST|OTHER_PRIVATE|OLD_REROLL|LEGACY_BATCH/;

for (const hostKind of ['native', 'luker']) for (const group of [false, true]) test(`${hostKind}: actual ${group ? 'group' : 'private'} request keeps own history and selects only other groups in this exact batch`, async () => {
  const f = fixture(hostKind), id = group ? 'own' : 'a';
  const input = group ? await f.reader.readForGroup(id) : await f.reader.readForContact(id);
  const selected = messages(input);
  assert.ok(selected.some(row => row.source.id === 'current-base'));
  assert.ok(selected.every(row => row.source.kind === 'group' && row.conversationId !== id && row.sourceBatch.key === f.batch.key));
  assert.doesNotMatch(JSON.stringify(selected), forbidden);
  assert.ok(input.previousMessages.some(row => row.text === (group ? 'OWN_GROUP_PAST' : 'OWN_PRIVATE_PAST')));
  assert.ok(input.history.some(row => row.text === (group ? 'OWN_GROUP_NOW' : 'OWN_PRIVATE_NOW')));
  assert.equal(input.phoneContext.some(row => row.source.id === 'public'), true); assert.equal(input.phoneContext.some(row => row.source.app === 'forum'), false);
  assert.doesNotMatch(f.scans.at(-1).scanText, forbidden); assert.match(f.scans.at(-1).scanText, /CURRENT_BASE/);
  const client = createModelClient({ host: f.h.host, sourceProvider: createApiSettings({ host: f.h.host }) });
  f.h.completion = { choices: [{ message: { content: JSON.stringify(group ? { anchor: { memberIds: ['a', 'b', '@user'], speakerIds: ['a'] }, messages: [{ speakerId: 'a', text: '合成回复。' }] } : { messages: [{ text: '合成回复。' }] }) } }] };
  const service = group ? createGroupService({ target: f.target, store: f.store, contextReader: f.reader, modelClient: client }) : createMessageService({ target: f.target, store: f.store, contextReader: f.reader, modelClient: client });
  const other = structuredClone(f.store.read().conversations.other);
  await service.continueChat(id);
  const body = f.h.modelRequests[0].body, sent = JSON.parse(body.messages.find(row => row.role === 'user').content);
  assert.deepEqual(messages(sent), selected); assert.deepEqual(sent.previousMessages, input.previousMessages); assert.deepEqual(sent.history, input.history);
  assert.equal(f.h.modelRequests.length, 1); assert.equal(f.h.metadataSaves, 1); assert.equal(f.h.settingsSaves, 0); assert.deepEqual(f.store.read().conversations.other, other);
});

test('cross-group quotes resolve only visible parents in the same batch and keep owner-based audience filtering', async () => {
  const f = fixture(), before = structuredClone(f.store.read());
  const privateRows = messages(await f.reader.readForContact('alias')), groupRows = messages(await f.reader.readForGroup('own'));
  for (const rows of [privateRows, groupRows]) {
    assert.equal(rows.find(row => row.source.id === 'visible-quote').replyTo.messageText, 'CURRENT_BASE');
    assert.deepEqual(rows.find(row => row.source.id === 'past-quote').replyTo, { messageId: 'past-0', missing: true });
    assert.deepEqual(rows.find(row => row.source.id === 'restricted-quote').replyTo, { messageId: 'private-b', missing: true });
    assert.ok(rows.some(row => row.source.id === 'legacy-scope'));
  }
  assert.ok(privateRows.some(row => row.source.id === 'private-a')); assert.ok(privateRows.some(row => row.source.id === 'one-now'));
  assert.equal(groupRows.some(row => row.source.id === 'private-a' || row.source.id === 'one-now'), false);
  assert.equal(privateRows.some(row => row.source.id === 'private-b'), false);
  assert.deepEqual(f.store.read(), before); assert.equal(f.h.metadataSaves, 0); assert.equal(f.h.modelRequests.length, 0);
});

test('no current cross-group SMS leaves no messages instead of filling from older groups or private accounts', async () => {
  const f = fixture();
  for (const id of ['own', 'other', 'one']) f.store.read().conversations[id] = f.store.read().conversations[id].filter(row => row.batch?.key !== f.batch.key);
  for (const input of [await f.reader.readForContact('a'), await f.reader.readForGroup('own')]) {
    assert.deepEqual(messages(input), []); assert.ok(input.phoneContext.some(row => row.source.id === 'public'));
    assert.doesNotMatch(f.scans.at(-1).scanText, forbidden);
  }
});

test('every current message and its full long quote are retained without projecting stale message bodies', async () => {
  const f = fixture(), long = '本楼全文'.repeat(20000);
  f.store.read().conversations.other = [f.row('full-parent', long), ...Array.from({ length: 100 }, (_, i) => f.row(`current-${i}`, `${i}完整本楼`, f.batch, ['a', 'b'], i === 99 ? { replyToId: 'full-parent' } : {})), { ...f.row('stale', '', f.past), get text() { throw new Error('stale body must not be projected'); }, get knownToIds() { throw new Error('stale audience must not be scanned'); } }];
  const input = await f.reader.readForGroup('own'), rows = messages(input).filter(row => row.conversationId === 'other');
  assert.equal(rows.length, 101); assert.equal(rows.find(row => row.source.id === 'full-parent').text, long);
  assert.equal(rows.find(row => row.source.id === 'current-99').replyTo.messageText, long); assert.equal(f.h.modelRequests.length, 0);
});

test('default phone material and social author material retain the existing past contract', async () => {
  const f = fixture();
  const direct = readPhoneContext(f.store.read(), { targetIds: ['a'], anchor: f.batch, defaultUser: '我' });
  assert.ok(direct.some(row => row.text === 'OTHER_GROUP_PAST_0')); assert.ok(direct.some(row => row.text === 'OTHER_PRIVATE_PAST'));
  assert.equal(direct.some(row => row.text === 'CURRENT_BASE'), false);
  const social = await f.reader.readForSocial([{ ...f.store.read().contacts[0], kind: 'contact' }]);
  const own = social.authors.find(row => row.id === 'a').phoneContext;
  assert.ok(own.some(row => row.text === 'OTHER_GROUP_PAST_0')); assert.equal(own.some(row => row.text === 'CURRENT_BASE'), false);
});
