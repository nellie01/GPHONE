const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DeviceLink, ConnectionDiagnostics, OfficialInviteConnection, chatExtension } = require('../device-link.js');

const invite = 'https://www.monsterparty.cc/play/remote/invite/session?token=fixture_only_secret';
const guestId = '00000000-0000-7000-8000-000000000000';
const direct = { conversationType: 'direct', latestUserMessage: '连接设备' };
const field = (tag, bytes) => [tag * 8 + 2, bytes.length, ...bytes];
const text = (tag, value) => field(tag, Buffer.from(value));
const snapshot = (session, guest) => field(3, [
  ...text(1, session), 16, 1,
  ...(guest ? field(6, text(1, guest)) : [])
]);

function fixture({ endpoint = 'wss://relay.monsterparty.cc/session?auth=a%20b', ok = true } = {}) {
  const sockets = [], requests = [];
  class FakeSocket {
    constructor(url) { this.url = url; this.sent = []; sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    send(bytes) { this.sent.push(Array.from(bytes)); }
    receive(bytes) { this.onmessage?.({ data: Uint8Array.from(bytes).buffer }); }
    close() { this.readyState = 3; }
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
  const action = tool.execute({ url: 'https://other.example/' }, direct);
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
    socket.receive(snapshot('session-1'));
    assert.equal(connection.ready, false);
    socket.receive([82, 0]); // ping
    assert.deepEqual(socket.sent[1], [106, 0]);
    socket.receive(field(2, field(2, text(1, guestId))));
    const result = await action;
    assert.equal(result.officialInviteConnected, true);
    assert.equal(result.officialDeviceCount, 0);
    assert.equal(result.bridgeConnected, false);
    assert.equal(result.ok, true);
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
  assert.match(result.officialStatus, /新的邀请/);
});
