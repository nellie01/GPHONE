const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { DeviceLink, ConnectionDiagnostics, chatExtension } = require('../device-link.js');

test('status tool reports disconnected and cannot claim official connectivity', () => {
  const link = new DeviceLink();
  const chat = chatExtension(link);
  const result = chat.tools[0].execute();
  assert.equal(result.bridgeConnected, false);
  assert.equal(result.officialInviteConnected, false);
  assert.equal(result.officialTestAvailable, false);
  assert.equal('automaticMotionAvailable' in result, false);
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
  assert.equal(definition.version, '0.5.4');
  assert.equal(definition.chat.tools.length, 5);
  assert.equal(definition.chat.tools[0].execute().bridgeConnected, false);
  assert.equal(connections, 0);
});

test('context snapshots never create tool execution records', () => {
  const link = new DeviceLink();
  const diagnostics = new ConnectionDiagnostics(link);
  const chat = chatExtension(link, diagnostics);
  chat.contextProvider(); chat.contextProvider();
  assert.equal(diagnostics.records.length, 0);
  const result = chat.tools[0].execute();
  assert.equal(diagnostics.records.length, 1);
  assert.equal(result.receipt.id, diagnostics.records[0].id);
  assert.equal(result.liveDeviceQuery, false);
  assert.equal(result.receipt.source, 'plugin-tool-handler');
});

test('queries record current local state and preserve previous receipts', () => {
  const link = new DeviceLink();
  let time = '2026-12-07T12:00:00.000Z';
  const diagnostics = new ConnectionDiagnostics(link, () => {}, () => time);
  const chat = chatExtension(link, diagnostics);
  const first = chat.tools[0].execute();
  link.ready = true;
  link.devices.set(1, { DeviceName: 'Simulator', DeviceIndex: 1 });
  time = '2026-12-07T12:01:00.000Z';
  const second = chat.tools[0].execute();
  assert.equal(first.bridgeConnected, false);
  assert.deepEqual(first.devices, []);
  assert.equal(second.bridgeConnected, true);
  assert.equal(second.devices.length, 1);
  assert.equal(second.observedAt, time);
  assert.notEqual(first.receipt.id, second.receipt.id);
  assert.notEqual(first.receipt.finishedAt, second.receipt.finishedAt);
});

test('stop receipt remains pending until acknowledgment and records failure', async () => {
  const link = new DeviceLink(); link.ready = true;
  let rejectStop;
  link.stop = () => new Promise((resolve, reject) => { rejectStop = reject; });
  const diagnostics = new ConnectionDiagnostics(link);
  const pending = chatExtension(link, diagnostics).tools[1].execute();
  assert.equal(diagnostics.records[0].state, 'running');
  assert.equal(diagnostics.records[0].finishedAt, undefined);
  rejectStop(Error('timeout'));
  const result = await pending;
  assert.equal(result.receipt.state, 'failed');
  assert.equal(result.stopRequestAcknowledged, false);
  assert.equal(diagnostics.records[0].state, 'failed');
});

test('execution history is bounded and omits device names and payloads', () => {
  const link = new DeviceLink();
  link.devices.set(1, { DeviceName: 'private-device', DeviceIndex: 1 });
  const diagnostics = new ConnectionDiagnostics(link);
  const chat = chatExtension(link, diagnostics);
  for (let i = 0; i < 45; i++) chat.tools[0].execute();
  assert.equal(diagnostics.records.length, 40);
  assert.equal(diagnostics.records[0].id, 6);
  assert.equal(JSON.stringify(diagnostics.records).includes('private-device'), false);
});

test('mounted UI displays records produced while app was closed', () => {
  let definition;
  const elements = new Map();
  const element = () => ({ children: [], append(child) { this.children.push(child); }, replaceChildren() { this.children = []; } });
  const container = { querySelector(selector) { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); } };
  const sandbox = {
    window: { RochePlugin: { register(value) { definition = value; } }, addEventListener() {} },
    document: { createElement: element, addEventListener() {} }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../device-link.js'), 'utf8'), sandbox, { timeout: 1000 });
  definition.chat.contextProvider();
  definition.chat.tools[0].execute();
  definition.apps[0].mount(container);
  assert.equal(elements.get('[data-no-records]').hidden, true);
  assert.match(elements.get('[data-records]').children[0].textContent, /#1 get_connection_status/);
  assert.equal(elements.get('[data-official-status]').textContent, '未添加官方邀请');
  definition.chat.tools[0].execute();
  assert.equal(elements.get('[data-records]').children.length, 2);
});

const connectContext = { conversationType: 'direct', latestUserMessage: '连接设备' };

test('the connect tool requires an explicit private message before opening a socket', async () => {
  const link = new DeviceLink(() => assert.fail('unexpected connection'));
  const tool = chatExtension(link).tools.find(tool => tool.id === 'connect_intiface');
  for (const context of [{ ...connectContext, conversationType: 'group' },
    { ...connectContext, latestUserMessage: '别连接设备' }, { ...connectContext, latestUserMessage: '查一下连接状态' }]) {
    const result = await tool.execute({}, context);
    assert.equal(result.reason, 'explicit_request_required');
    assert.equal(result.bridgeConnected, false);
  }
});

test('chat connect opens local Intiface, scans, and survives opening and closing the panel', async () => {
  let definition;
  const sockets = [];
  const listeners = new Map();
  class Socket {
    constructor(url) {
      this.url = url; this.requests = []; sockets.push(this);
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(raw) {
      const [[type, { Id }]] = Object.entries(JSON.parse(raw)[0]);
      this.requests.push(type);
      let response = { Ok: { Id } };
      if (type === 'RequestServerInfo') response = { ServerInfo: { Id, MessageVersion: 3 } };
      if (type === 'RequestDeviceList') response = { DeviceList: { Id, Devices: [] } };
      queueMicrotask(() => this.emit(response));
    }
    emit(message) { this.onmessage?.({ data: JSON.stringify([message]) }); }
    close() { this.readyState = 3; }
  }
  const events = {
    addEventListener(name, listener) { listeners.set(name, listener); },
    removeEventListener(name) { listeners.delete(name); }
  };
  const element = () => ({ append() {}, replaceChildren() {} });
  const sandbox = {
    window: { ...events, WebSocket: Socket, RochePlugin: { register(value) { definition = value; } } },
    document: { ...events, createElement: element, hidden: false },
    URL, setTimeout, clearTimeout, setInterval, clearInterval
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../device-link.js'), 'utf8'), sandbox, { timeout: 1000 });
  const tool = definition.chat.tools.find(tool => tool.id === 'connect_intiface');
  const status = () => definition.chat.tools[0].execute();
  try {
    const results = await Promise.all([
      tool.execute({ endpoint: 'ws://example.test/' }, connectContext), tool.execute({}, connectContext)
    ]);
    assert.ok(results.every(result => result.ok && result.bridgeConnected && result.scanning));
    assert.equal(results[0].receipt.state, 'connected');
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0].url, 'ws://127.0.0.1:12345/');
    assert.deepEqual(sockets[0].requests, ['RequestServerInfo', 'RequestDeviceList', 'StartScanning']);
    sockets[0].emit({ DeviceAdded: { Id: 0, DeviceIndex: 1, DeviceName: 'Simulator' } });
    sockets[0].emit({ ScanningFinished: { Id: 0 } });
    assert.equal(status().scanning, false);
    assert.equal(status().devices[0].name, 'Simulator');
    const app = definition.apps[0];
    app.mount({ querySelector: element });
    app.unmount();
    assert.equal(status().bridgeConnected, true);
    sandbox.document.hidden = true;
    listeners.get('visibilitychange')();
    await new Promise(setImmediate);
    assert.equal(status().bridgeConnected, false);
    assert.equal(sockets[0].requests.includes('StopAllDevices'), false);
    assert.equal(listeners.size, 0);
  } finally { listeners.get('pagehide')?.(); }
});

test('connection failure returns an actual failure without claiming device detection', async () => {
  const attempted = [];
  class OfflineSocket {
    constructor(url) { attempted.push(url); queueMicrotask(() => { this.onerror(); this.onclose(); }); }
    close() {}
  }
  const link = new DeviceLink(OfflineSocket);
  const tool = chatExtension(link).tools.find(tool => tool.id === 'connect_intiface');
  const result = await tool.execute({}, connectContext);
  assert.equal(result.reason, 'bridge_unreachable');
  assert.equal(result.bridgeConnected, false);
  assert.deepEqual(result.devices, []);
  assert.equal(result.receipt.state, 'failed');
  assert.equal(link.ws, null);
  assert.deepEqual(attempted, ['ws://127.0.0.1:12345/', 'ws://[::1]:12345/']);
  assert.match(result.status, /没连上 Intiface Central/);
});

test('a saved address is used by the chat tool and browser policy errors are reported separately', async () => {
  let definition;
  const attempted = [];
  const sandbox = {
    window: {
      localStorage: { getItem: () => 'wss://localhost:54321' },
      WebSocket: class { constructor(url) { attempted.push(url); throw Object.assign(Error('policy failure'), { name: 'SecurityError' }); } },
      RochePlugin: { register(value) { definition = value; } }
    },
    URL, clearTimeout, clearInterval
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../device-link.js'), 'utf8'), sandbox, { timeout: 1000 });
  const tool = definition.chat.tools.find(tool => tool.id === 'connect_intiface');
  const result = await tool.execute({}, connectContext);
  assert.deepEqual(attempted, ['wss://localhost:54321/']);
  assert.equal(result.reason, 'browser_blocked');
  assert.match(result.status, /浏览器拦截/);
});
