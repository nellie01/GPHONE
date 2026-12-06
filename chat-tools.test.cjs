const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { DeviceLink, chatExtension } = require('../device-link.js');

test('status tool reports disconnected and cannot claim official connectivity', () => {
  const link = new DeviceLink();
  const chat = chatExtension(link);
  const result = chat.tools[0].execute();
  assert.equal(result.bridgeConnected, false);
  assert.equal(result.officialInviteConnected, false);
  assert.equal(result.automaticMotionAvailable, false);
  assert.deepEqual(chat.scope.conversationTypes, ['direct']);
});
test('stop tool does not claim success while disconnected', async () => {
  const link = new DeviceLink(); let called = false;
  link.stop = async () => { called = true; };
  const result = await chatExtension(link).tools[1].execute();
  assert.equal(called, false); assert.equal(result.ok, false);
  assert.equal(result.stopRequestAcknowledged, false);
});
test('stop acknowledgment is distinct from physical verification', async () => {
  const link = new DeviceLink(); link.ready = true; let called = false;
  link.stop = async () => { called = true; };
  const result = await chatExtension(link).tools[1].execute();
  assert.equal(called, true); assert.equal(result.ok, true);
  assert.equal(result.stopRequestAcknowledged, true);
  assert.equal(result.devicePhysicalStateVerified, false);
});
test('stop failure remains a structured failure', async () => {
  const link = new DeviceLink(); link.ready = true;
  link.stop = async () => { throw Error('timeout'); };
  const result = await chatExtension(link).tools[1].execute();
  assert.equal(result.ok, false); assert.equal(result.reason, 'stop_unconfirmed');
});
test('browser registration exposes verified Roche tools without network activity', () => {
  let definition, connections = 0;
  class Socket { constructor() { connections++; } }
  const sandbox = { window: { WebSocket: Socket, RochePlugin: { register(value) { definition = value; } } } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../device-link.js'), 'utf8'), sandbox, { timeout: 1000 });
  assert.equal(definition.version, '0.2.0');
  assert.equal(definition.chat.tools.length, 2);
  assert.equal(definition.chat.tools[0].execute().bridgeConnected, false);
  assert.equal(connections, 0);
});
