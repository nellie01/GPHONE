const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DeviceLink, ConnectionDiagnostics, OfficialInviteConnection, chatExtension } = require('../device-link.js');

const invite = 'https://www.monsterparty.cc/play/remote/invite/session?token=fixture_only_secret';
const guestId = '00000000-0000-7000-8000-000000000000';
const direct = { conversationType: 'direct', latestUserMessage: '连接设备' };
function field(tag, bytes) {
  const length = bytes.length < 128 ? [bytes.length] : [128 + (bytes.length % 128), Math.floor(bytes.length / 128)];
  return [tag * 8 + 2, ...length, ...bytes];
}
const text = (tag, value) => field(tag, Buffer.from(value));
const participant = (id, online = true, nickname = '') => [
  ...text(1, id), ...(nickname ? text(2, nickname) : []), ...(online ? [56, 1] : [])
];
const snapshot = (session, guest) => field(3, [
  ...text(1, session), 16, 1,
  ...(guest ? field(6, participant(guest)) : [])
]);

function fixture({ endpoint = 'wss://relay.monsterparty.cc/session?auth=a%20b', ok = true } = {}) {
  const sockets = [], requests = [];
  class FakeSocket {
    constructor(url) { this.url = url; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    send(bytes) { this.sent.push(Array.from(bytes)); }
    receive(bytes) { this.onmessage?.({ data: Uint8Array.from(bytes).buffer }); }
    close() { this.readyState = 3; }
    drop() { this.close(); this.onclose?.(); }
  }
  const connection = new OfficialInviteConnection({
    Socket: FakeSocket, makeGuestId: () => guestId,
    async fetchSession(url, opts) {
      requests.push({ url, opts });
      return { ok, json: async () => ({ data: { session_id: 'session-1', ws_endpoint: endpoint } }) };
    }
  });
  const bridge = new DeviceLink(() => assert.fail('official route must not use Intiface'));
  const chat = chatExtension(bridge, new ConnectionDiagnostics(bridge, undefined, undefined, connection));
  const tool = chat.tools.find(candidate => candidate.id === 'connect_official_invite');
  return { connection, sockets, requests, chat, tool };
}

test('chat joins only the saved official invite and waits for a confirmed participant', async () => {
  const { connection, sockets, requests, tool, chat } = fixture();
  connection.setInvite(invite);
  const action = tool.execute({ url: 'https://other.example/' }, { ...direct, contact: { name: 'Simon' } });
  try {
    await new Promise(setImmediate);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, 'https://api.monsterparty.cc/play/v3/remote/session?token=fixture_only_secret');
    assert.equal(requests[0].opts.credentials, 'omit');
    assert.equal(requests[0].opts.redirect, 'error');
    const socket = sockets[0];
    assert.equal(socket.url, 'wss://relay.monsterparty.cc/session?auth=a%20b&codec=pb&codec_version=2');
    assert.equal(socket.binaryType, 'arraybuffer');
    socket.open();
    assert.equal(socket.sent[0][0], 18); // join
    assert.ok(Buffer.from(socket.sent[0]).includes(Buffer.from(guestId)));
    assert.ok(Buffer.from(socket.sent[0]).includes(Buffer.from('Simon · Roche')));
    socket.receive(snapshot('session-1'));
    assert.equal(connection.ready, false);
    socket.receive([82, 0]); // ping
    assert.deepEqual(socket.sent[1], [106, 0]);
    socket.receive(field(2, field(2, participant(guestId, false))));
    assert.equal(connection.ready, false);
    assert.match(connection.status, /尚未确认/);
    socket.receive(field(2, field(2, participant(guestId, true, 'Simon · Roche'))));
    const result = await action;
    assert.equal(result.officialInviteConnected, true);
    assert.equal(result.officialDeviceCount, 0);
    assert.equal(result.bridgeConnected, false);
    assert.equal(result.ok, true);
    assert.equal(result.officialVisitorName, 'Simon · Roche');
    assert.doesNotMatch(JSON.stringify(result) + chat.contextProvider(), /fixture_only_secret|relay\.monsterparty/);
    socket.receive(field(7, field(1, [8, 7])));
    assert.equal(chat.tools[0].execute().officialDeviceCount, 1);
    connection.clear();
    assert.equal(connection.ready, false);
    assert.equal(connection.token, null);
    assert.equal(socket.readyState, 3);
    assert.deepEqual(socket.sent.map(frame => frame[0]), [18, 106, 26]); // join, pong, leave only
  } finally { connection.disconnect(); }
});

test('rejects non-official invitation links, endpoints and unrequested calls', async () => {
  const { connection, sockets, requests, tool } = fixture({ endpoint: 'wss://monsterparty.cc.example.invalid/ws' });
  assert.throws(() => connection.setInvite('https://example.invalid/play/remote/invite/session?token=fixture_only_secret'));
  assert.throws(() => connection.setInvite(invite + '&token=second_token'));
  connection.setInvite(invite);
  const unsolicited = await tool.execute({}, { ...direct, latestUserMessage: '继续聊天' });
  assert.equal(unsolicited.reason, 'explicit_request_required');
  assert.equal(requests.length, 0);
  const result = await tool.execute({}, direct);
  assert.equal(result.officialInviteConnected, false);
  assert.match(result.officialStatus, /尚未识别/);
  assert.equal(sockets.length, 0);
});

test('mismatched and finished sessions never report a connection', async () => {
  for (const message of [snapshot('other-session', guestId), [32, 4], [26, 255]]) {
    const { connection, tool, sockets } = fixture();
    connection.setInvite(invite);
    const result = tool.execute({}, direct);
    await new Promise(setImmediate);
    sockets[0].open();
    sockets[0].receive(message);
    assert.equal((await result).officialInviteConnected, false);
    assert.equal(sockets[0].readyState, 3);
  }
});

test('expired invitations do not open a socket', async () => {
  const { connection, sockets, tool } = fixture({ ok: false });
  connection.setInvite(invite);
  const result = await tool.execute({}, direct);
  assert.equal(result.officialInviteConnected, false);
  assert.equal(sockets.length, 0);
  assert.match(result.officialStatus, /新邀请/);
});

async function connectFixture() {
  const setup = fixture();
  setup.connection.setInvite(invite);
  const joined = setup.connection.connect();
  await new Promise(setImmediate);
  const socket = setup.sockets[0];
  socket.open(); socket.receive(snapshot('session-1', guestId));
  await joined;
  return setup;
}

test('a brief switch away sends no leave and requires a fresh response on return', async () => {
  const { connection, sockets, chat } = await connectFixture();
  try {
    const socket = sockets[0];
    socket.receive(field(7, field(1, [8, 7])));
    assert.equal(chat.tools[0].execute().officialDeviceCount, 1);
    connection.setForeground(false);
    socket.receive([82, 0]);
    assert.equal(connection.ready, false);
    assert.deepEqual(socket.sent.map(frame => frame[0]), [18, 106]);
    connection.setForeground(true);
    assert.equal(connection.ready, false);
    socket.receive([82, 0]);
    assert.equal(connection.ready, false, 'transport heartbeat does not confirm visitor presence');
    socket.receive(field(2, field(2, participant(guestId))));
    assert.equal(connection.ready, true);
    assert.equal(chat.tools[0].execute().officialDeviceCountKnown, false);
    assert.equal(sockets.length, 1);
  } finally { connection.clear(); }
});

test('background socket loss reconnects once on return with the same guest', async () => {
  const { connection, sockets, requests } = await connectFixture();
  try {
    connection.setForeground(false);
    sockets[0].drop();
    assert.equal(sockets.length, 1, 'no background reconnect');
    assert.equal(connection.resumePending, true);
    connection.setForeground(true);
    assert.equal(sockets.length, 2);
    assert.equal(requests.length, 1, 'reuse the current official session address');
    const resumed = sockets[1];
    resumed.open();
    assert.deepEqual(resumed.sent[0], sockets[0].sent[0]);
    resumed.receive(snapshot('session-1', guestId));
    assert.equal(connection.ready, true);
    resumed.drop();
    assert.equal(connection.ready, false);
    assert.equal(sockets.length, 2, 'no reconnect loop');
  } finally { connection.clear(); }
});

test('an ended official session or a cleared invite cannot resume', async () => {
  for (const finish of [setup => setup.sockets[0].receive([32, 4]), setup => setup.connection.clear()]) {
    const setup = await connectFixture();
    const { connection, sockets } = setup;
    try {
      connection.setForeground(false);
      finish(setup);
      connection.setForeground(true);
      assert.equal(connection.ready, false);
      assert.equal(connection.resumePending, false);
      assert.equal(sockets.length, 1);
      await assert.rejects(connection.connect());
    } finally { connection.clear(); }
  }
});

test('a silently stalled socket gets one foreground reconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, sockets } = await connectFixture();
  try {
    connection.setForeground(false);
    connection.setForeground(true);
    sockets[0].receive([82, 0]);
    assert.equal(connection.ready, false);
    t.mock.timers.tick(3999);
    assert.equal(sockets.length, 1);
    t.mock.timers.tick(1);
    assert.equal(sockets.length, 2);
    assert.equal(sockets[0].readyState, 3);
    assert.equal(connection.ready, false);
    sockets[1].drop();
    assert.equal(sockets.length, 2);
  } finally { connection.clear(); }
});

const testContext = { ...direct, latestUserMessage: '测试设备' };
const armedContext = connection => ({ ...testContext, conversationId: 'direct-1', latestUserMessage: connection.testArm.command });
const component = (type, enabled = true) => field(5, [...text(1, type), ...(enabled ? [16, 1] : [])]);
const remoteDevice = (type = 'vib', connected = true) => [8, 7,
  ...component('stretch'), ...component(type), ...component('__mp_device_connected__', connected)];

async function readyForTest(options = {}) {
  const setup = await connectFixture();
  const { sockets } = setup;
  sockets[0].receive(field(3, [
    ...text(1, 'session-1'), 16, 2, ...field(4, [8, options.mode || 1]),
    ...field(5, [...participant('host-online'), ...field(9, remoteDevice(options.type, options.connected))]),
    ...field(6, participant(guestId))
  ]));
  return { ...setup, testTool: setup.chat.tools.find(tool => tool.id === 'test_official_device') };
}

test('one chat test sends only the reported vibration channel and requests stop after 600 ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, sockets, testTool, chat } = await readyForTest();
  const socket = sockets[0];
  try {
    assert.equal((await testTool.execute({}, testContext)).testCommandSent, false);
    connection.armTest();
    assert.equal((await testTool.execute({}, direct)).testCommandSent, false);
    const authorized = armedContext(connection);
    assert.match(await chat.preflight(testContext), /完整指令/);
    assert.equal(socket.sent.length, 1);
    assert.equal(await chat.preflight({ ...authorized, conversationType: 'group' }), '');
    const preflight = chat.preflight(authorized);
    const result = testTool.execute({ speed: 99, duration: 50000 }, authorized);
    const motion = field(4, [8, 7, ...field(2, [0, 10])]);
    assert.deepEqual(socket.sent.slice(1), [motion]);
    t.mock.timers.tick(599);
    assert.equal(socket.sent.length, 2);
    t.mock.timers.tick(1);
    assert.deepEqual(socket.sent.slice(1), [motion, field(4, [8, 7, ...field(2, [0, 0])]), [50, 0]]);
    const completed = await result;
    assert.equal(completed.testCommandSent, true);
    assert.equal(completed.stopRequestSent, true);
    assert.equal(completed.deviceResponded, null);
    assert.match(await preflight, /已发送停止请求/);
    assert.equal((await testTool.execute({}, authorized)).receipt.id, completed.receipt.id);
    assert.equal(socket.sent.length, 4, 'replaying the same command returns its receipt without sending again');
    connection.armTest();
    await chat.preflight(authorized);
    assert.equal(socket.sent.length, 4, 'an old command cannot consume a new authorization');
  } finally { connection.clear(); }
});

test('offline, unsupported and synchronized devices cannot be armed for an official test', async () => {
  for (const options of [{ connected: false }, { type: 'electric' }, { mode: 2 }]) {
    const { connection, sockets, testTool } = await readyForTest(options);
    try {
      assert.equal(connection.testTarget(), null);
      assert.throws(() => connection.armTest());
      assert.equal((await testTool.execute({}, testContext)).testCommandSent, false);
      assert.deepEqual(sockets[0].sent.map(frame => frame[0]), [18]);
    } finally { connection.clear(); }
  }
});

test('properly reported groups stay blocked and known combined outputs get safe channel selection', async () => {
  const { connection, sockets } = await readyForTest();
  try {
    const socket = sockets[0];
    const single = [8, 7, ...component('stretch'), ...component('vib', false), ...component('vib')];
    socket.receive(field(7, field(1, [...single, 48, 5, 56, 6, ...field(8, [7, 8])])));
    assert.equal(connection.testTarget(), null);
    assert.match(connection.testAvailability(), /组合设备/);
    socket.receive(field(7, [ ...field(1, single), ...field(1, [8, 8, ...component('__mp_device_connected__', false)]) ]));
    assert.equal(connection.testAvailability(), '');
    assert.equal(connection.testTarget().channelIndex, 2);
    socket.receive(field(7, field(1, [8, 7, ...component('stretch')])));
    assert.match(connection.testAvailability(), /没有报告已启用的震动/);
    assert.match(connection.testDeviceSummary(), /伸缩（开启）/);
  } finally { connection.clear(); }
});

test('product 192 with suction enabled and vibration disabled tests suction only', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, sockets } = await readyForTest();
  try {
    const confirmedVibration = connection.testTarget().fingerprint;
    const source = sockets[0];
    source.receive(field(7, field(1, [8, 7, 16, 192, 1, ...component('suck'), ...component('vib', false)])));
    assert.match(connection.testDeviceSummary(), /产品 192 · 吸力（开启）、震动（关闭）/);
    assert.equal(connection.testTarget().channelName, '吸力');
    assert.throws(() => connection.startPanelTest(confirmedVibration), /通道状态已变化/);
    assert.throws(() => connection.armTest(confirmedVibration), /通道状态已变化/);
    assert.equal(source.sent.length, 1);
    const result = connection.startPanelTest(connection.testTarget().fingerprint);
    assert.deepEqual(source.sent[1], field(4, [8, 7, ...field(2, [10, 0])]));
    t.mock.timers.tick(600);
    assert.deepEqual(source.sent.slice(2), [field(4, [8, 7, ...field(2, [0, 0])]), [50, 0]]);
    assert.equal((await result).stopRequestSent, true);
  } finally { connection.clear(); }
});

test('switching to the background interrupts the test and requests an immediate stop', async () => {
  const { connection, sockets, testTool } = await readyForTest();
  try {
    connection.armTest();
    const result = testTool.execute({}, armedContext(connection));
    connection.setForeground(false);
    assert.deepEqual(sockets[0].sent.slice(-2), [field(4, [8, 7, ...field(2, [0, 0])]), [50, 0]]);
    const interrupted = await result;
    assert.equal(interrupted.interrupted, true);
    assert.equal(interrupted.stopRequestSent, true);
    assert.equal(connection.activeTest, null);
  } finally { connection.clear(); }
});

test('socket loss after a command does not report that the device stopped', async () => {
  const { connection, sockets, testTool } = await readyForTest();
  try {
    connection.armTest();
    const result = testTool.execute({}, armedContext(connection));
    sockets[0].drop();
    const failed = await result;
    assert.equal(failed.testCommandSent, true);
    assert.equal(failed.stopRequestSent, false);
    assert.match(failed.message, /实体开关/);
  } finally { connection.clear(); }
});
