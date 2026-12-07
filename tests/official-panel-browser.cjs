// Run with ROCHE_BROWSER_EXE set to the path of Chrome or Edge.
const { execFile } = require('node:child_process');
const { mkdtemp, readFile, realpath, rm } = require('node:fs/promises');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { promisify } = require('node:util');
const assert = require('node:assert/strict');

function mockServer() {
  window.RochePlugin = { register(value) { window.registeredPlugin = value; } };
  window.confirm = message => { window.lastConfirm = message; return window.userConfirmed; };
  window.fetch = async () => ({
    ok: true, json: async () => ({ data: { session_id: 'panel-test', ws_endpoint: 'wss://fixture.monsterparty.cc/session' } })
  });
  window.WebSocket = class {
    constructor() {
      window.fixtureSocket = this; this.sent = [];
      queueMicrotask(() => { this.readyState = 1; this.onopen(); });
    }
    send(data) { this.sent.push(Array.from(data)); }
    receive(bytes) { this.onmessage({ data: Uint8Array.from(bytes).buffer }); }
    close() { this.readyState = 3; }
  };
}

async function exercisePanel() {
  function check(value, message) { if (!value) throw Error(message); }
  const node = name => document.querySelector('[data-' + name + ']');
  const field = (tag, bytes) => [tag * 8 + 2,
    ...(bytes.length < 128 ? [bytes.length] : [(bytes.length % 128) + 128, Math.floor(bytes.length / 128)]), ...bytes];
  const text = (tag, value) => field(tag, new TextEncoder().encode(value));
  const bytesEqual = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
  const registration = window.registeredPlugin;
  check(registration.version === '0.5.4', 'Unexpected plugin version');
  registration.apps[0].mount(document.getElementById('app'));
  check(node('test-now').textContent === '立即测试', 'Direct test button did not mount');
  check(node('test-now').disabled && node('test-blocked').textContent.includes('先连接'), 'Disabled test lacks an explanation');

  node('invite').value = 'https://www.monsterparty.cc/play/remote/invite/session?token=simulation_only';
  node('invite-save').click();
  node('official-connect').click();
  await new Promise(resolve => setTimeout(resolve, 50));
  const socket = window.fixtureSocket;
  check(socket && socket.sent.length === 1 && socket.sent[0][0] === 18, 'Visitor did not join the simulated session');
  const guest = new TextDecoder().decode(Uint8Array.from(socket.sent[0]))
    .match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/u)?.[0];
  check(guest, 'Join packet lacks a guest identifier');
  const channel = type => field(5, [...text(1, type), 16, 1]);
  const device = [8, 7, 16, 123, ...channel('stretch'), ...channel('vib'), ...channel('vib'), 48, 0, 56, 0, 66, 0];
  const host = [...text(1, 'host'), 56, 1, ...field(9, device)];
  socket.receive(field(3, [
    ...text(1, 'panel-test'), 16, 2, ...field(4, [8, 1]),
    ...field(5, host), ...field(6, [...text(1, guest), 56, 1])
  ]));
  check(!node('test-now').disabled && node('test-now').textContent === '立即测试震动', 'Wrong action for a vibration device');
  check(node('test-profile').textContent.includes('产品 123 · 伸缩（开启）、震动（开启）、震动（开启）'), 'Panel does not show reported channels');
  window.userConfirmed = false;
  node('test-now').click();
  check(socket.sent.length === 1, 'Canceling confirmation sent a command');

  window.userConfirmed = true;
  node('test-now').click();
  check(bytesEqual(socket.sent[1], field(4, [8, 7, ...field(2, [0, 10, 0])])), 'Button energized a channel other than the first vibration output');
  check(node('test-now').disabled && !node('test-cancel').disabled, 'Controls did not change during the test');
  await new Promise(resolve => setTimeout(resolve, 675));
  check(bytesEqual(socket.sent[2], field(4, [8, 7, ...field(2, [0, 0, 0])])), 'Channels were not zeroed');
  check(bytesEqual(socket.sent[3], [50, 0]), 'The official stop request was not sent');
  check(node('test-status').textContent.includes('已发送停止请求'), 'The panel did not show the result');
  check(node('records').textContent.includes('official_panel_test'), 'No record of the test');
  check(!node('test-now').disabled, 'The button stayed disabled after completion');

  const suctionDevice = [8, 7, 16, 192, 1, ...channel('suck'), ...field(5, text(1, 'vib'))];
  socket.receive(field(7, field(1, suctionDevice)));
  check(node('test-profile').textContent.includes('产品 192 · 吸力（开启）、震动（关闭）'), 'Missing suction device profile');
  check(!node('test-now').disabled && node('test-now').textContent === '立即测试吸力', 'Missing separate suction test action');
  node('test-now').click();
  check(window.lastConfirm.includes('吸力'), 'Confirmation did not identify suction');
  check(bytesEqual(socket.sent[4], field(4, [8, 7, ...field(2, [10, 0])])), 'Suction test sent nonzero vibration output');
  await new Promise(resolve => setTimeout(resolve, 675));
  check(bytesEqual(socket.sent[5], field(4, [8, 7, ...field(2, [0, 0])])), 'Suction test did not zero both channels');
  check(bytesEqual(socket.sent[6], [50, 0]), 'Suction test did not send stop');

  socket.receive(field(6, [8, 2]));
  check(node('test-now').disabled && node('test-blocked').textContent.includes('异步'), 'No explanation when the mode blocks testing');
  node('official-clear').click();
}

const html = [
  '<!doctype html><meta charset="utf-8"><main id="app"></main><output id="result"></output>',
  '<script>(' + mockServer + ')();</script><script src="/plugin.js"></script>',
  '<script>(' + exercisePanel + ')().then(() => document.getElementById("result").textContent = "PANEL_SMOKE_OK")',
  '.catch(error => document.getElementById("result").textContent = "PANEL_SMOKE_FAILED: " + error.message);</script>'
].join('\n');

async function main() {
  const browser = process.env.ROCHE_BROWSER_EXE;
  assert.ok(browser, 'Set ROCHE_BROWSER_EXE to your Chrome or Edge executable.');
  const plugin = await readFile(join(__dirname, '..', 'device-link.js'));
  const tempParent = await realpath(tmpdir());
  const profile = await mkdtemp(join(tempParent, 'roche-panel-test-'));
  const server = createServer((request, response) => {
    if (request.url === '/plugin.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      response.end(plugin);
    } else if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html);
    } else { response.writeHead(404); response.end(); }
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const { stdout } = await promisify(execFile)(browser, [
      '--headless=new', '--disable-gpu', '--disable-background-networking', '--no-first-run',
      '--no-default-browser-check', '--window-size=390,844', '--virtual-time-budget=4000',
      '--user-data-dir=' + profile, '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/'
    ], { windowsHide: true, timeout: 25000 });
    const marker = stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(marker, 'PANEL_SMOKE_OK', marker || 'Browser did not finish the smoke test');
    console.log('Browser panel smoke passed: join, cancel, run, stop, record, blocked state.');
  } finally {
    server.close();
    const resolved = await realpath(profile);
    assert.equal(dirname(resolved), tempParent);
    await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => {});
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
