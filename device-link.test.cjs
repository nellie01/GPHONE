const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DeviceLink } = require('../device-link.js');
class Socket {
  constructor() { this.readyState = 0; this.sent = []; queueMicrotask(() => { this.readyState = 1; this.onopen?.(); }); }
  send(raw) {
    const packet = JSON.parse(raw)[0]; const [type, data] = Object.entries(packet)[0]; this.sent.push(packet);
    let response = { Ok: { Id: data.Id } };
    if (type === 'RequestServerInfo') response = { ServerInfo: { Id: data.Id, MessageVersion: 3, MaxPingTime: 2000 } };
    if (type === 'RequestDeviceList') response = { DeviceList: { Id: data.Id, Devices: [
      { DeviceIndex: 1, DeviceName: 'Mock', DeviceMessages: { ScalarCmd: [{ ActuatorType: 'Oscillate' }, { ActuatorType: 'Vibrate' }] } }
    ] } };
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify([response]) }));
  }
  close() { this.readyState = 3; this.onclose?.(); }
}
test('rejects remote endpoints, credentials and unexpected schemes', () => {
  for (const url of ['https://localhost', 'ws://example.com', 'ws://localhost.evil.com', 'ws://user:pass@localhost', 'ws://localhost?token=x']) assert.throws(() => DeviceLink.endpoint(url));
  assert.equal(DeviceLink.endpoint('ws://127.0.0.1:12345'), 'ws://127.0.0.1:12345/');
});
test('handshake, capability indices, bounded test and timed stop', async () => {
  const client = new DeviceLink(Socket);
  try {
    await client.connect('ws://localhost:12345'); const socket = client.ws;
    assert.equal(client.ready, true); assert.equal(client.devices.size, 1);
    await assert.rejects(client.test(1, 0), /振动通道/);
    await client.test(1, 1);
    assert.deepEqual(socket.sent.find(p => p.ScalarCmd).ScalarCmd.Scalars, [{ Index: 1, Scalar: 0.1, ActuatorType: 'Vibrate' }]);
    await assert.rejects(client.test(1, 1), /已有测试/);
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert(socket.sent.some(p => p.StopAllDevices)); assert.equal(client.active, false);
  } finally { await client.disconnect(); }
});
test('no actuation without server watchdog; removed devices rejected', async () => {
  const client = new DeviceLink(Socket);
  try {
    await client.connect('ws://localhost'); client.maxPingTime = 0;
    await assert.rejects(client.test(1, 1), /心跳/);
    assert(!client.ws.sent.some(p => p.ScalarCmd)); client.maxPingTime = 2000;
    client.receive(JSON.stringify([{ DeviceRemoved: { Id: 0, DeviceIndex: 1 } }]));
    await assert.rejects(client.test(1, 1), /失效/);
  } finally { await client.disconnect(); }
});
test('connection loss clears stale devices and never claims stopped', async () => {
  const client = new DeviceLink(Socket); await client.connect('ws://localhost');
  client.ws.close(); assert.equal(client.ready, false); assert.equal(client.devices.size, 0);
  assert.match(client.status, /未确认/); await assert.rejects(client.test(1, 1));
});
test('malformed server input closes the connection', async () => {
  const client = new DeviceLink(Socket); await client.connect('ws://localhost');
  client.receive('not json'); assert.equal(client.ready, false); assert.equal(client.ws, null);
});
test('server error and wrong response type reject requests', async () => {
  const client = new DeviceLink(Socket); await client.connect('ws://localhost');
  try {
    client.ws.send = raw => { const data = Object.values(JSON.parse(raw)[0])[0]; queueMicrotask(() => client.receive(JSON.stringify([{ Error: { Id: data.Id, ErrorMessage: 'denied' } }]))); };
    await assert.rejects(client.refresh(), /denied/);
    client.ws.send = raw => { const data = Object.values(JSON.parse(raw)[0])[0]; queueMicrotask(() => client.receive(JSON.stringify([{ Ok: { Id: data.Id } }]))); };
    await assert.rejects(client.refresh(), /不匹配/);
  } finally { client.fail('done'); }
});
