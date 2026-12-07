/* Roche Device Link 0.3.1 — original implementation, Buttplug protocol v3. */
(() => {
  'use strict';
  const DEFAULT_ENDPOINT = 'ws://127.0.0.1:12345/';
  const IPV6_ENDPOINT = 'ws://[::1]:12345/';
  const ENDPOINT_SETTING = 'roche-device-link:local-address';
  const UNREACHABLE = '没连上 Intiface Central。请确认同一台设备上的 App 已点 ▶。';
  const CONNECT_COMMAND = /^(?:请\s*)?(?:帮我\s*)?(?:重新\s*)?连接设备[。！!]*$/u;
  class ConnectionError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  class DeviceLink {
    constructor(Socket = globalThis.WebSocket, changed = () => {}) {
      this.Socket = Socket; this.changed = changed; this.pending = new Map();
      this.devices = new Map(); this.nextId = 1; this.status = '未连接';
      this.ready = false; this.active = false; this.maxPingTime = 0;
      this.fromChat = false; this.scanning = false;
      this.preferredEndpoint = DEFAULT_ENDPOINT;
    }
    notify(message) { this.status = message; this.changed(); }
    static endpoint(value) {
      let u;
      try { u = new URL(value); }
      catch { throw Error('请输入有效的本机 Intiface 地址'); }
      if (!['ws:', 'wss:'].includes(u.protocol) || u.username || u.password || u.search || u.hash)
        throw Error('请输入无密码、无查询参数的 WebSocket 地址');
      if (!['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
        throw Error('此版本仅连接本机 Intiface；不支持远程或局域网地址');
      return u.href;
    }
    request(type, fields = {}, expected = 'Ok') {
      if (!this.ws || this.ws.readyState !== 1) return Promise.reject(Error('连接未建立'));
      const Id = this.nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { this.pending.delete(Id); reject(Error(type + ' 响应超时')); }, 3000);
        this.pending.set(Id, { resolve, reject, timer, expected });
        try { this.ws.send(JSON.stringify([{ [type]: { ...fields, Id } }])); }
        catch (error) { clearTimeout(timer); this.pending.delete(Id); reject(error); }
      });
    }
    receive(raw) {
      let packets;
      try { packets = JSON.parse(raw); if (!Array.isArray(packets)) throw Error(); }
      catch { this.fail('服务器返回了无效消息'); return; }
      for (const packet of packets) {
        if (!packet || typeof packet !== 'object') continue;
        const [type, data] = Object.entries(packet)[0] || [];
        if (!data || typeof data !== 'object') continue;
        if (type === 'DeviceList' && Array.isArray(data.Devices)) {
          this.devices = new Map(data.Devices.map(d => [d.DeviceIndex, d])); this.changed();
        }
        if (type === 'DeviceAdded') { this.devices.set(data.DeviceIndex, data); this.changed(); }
        if (type === 'DeviceRemoved') { this.devices.delete(data.DeviceIndex); this.changed(); }
        if (type === 'ScanningFinished') this.finishScan();
        const waiter = this.pending.get(data.Id);
        if (!waiter) continue;
        clearTimeout(waiter.timer); this.pending.delete(data.Id);
        if (type === 'Error') waiter.reject(Error(String(data.ErrorMessage || '服务器拒绝请求')));
        else if (type !== waiter.expected) waiter.reject(Error('服务器响应类型不匹配：' + type));
        else waiter.resolve(data);
      }
    }
    async connect(address, { fromChat = false } = {}) {
      if (this.ws) throw Error('请先断开当前连接');
      const endpoint = DeviceLink.endpoint(address);
      let ws, opened = false;
      try {
        ws = this.ws = new this.Socket(endpoint);
        this.fromChat = fromChat;
        ws.onmessage = event => { if (this.ws === ws) this.receive(event.data); };
        ws.onclose = () => {
          if (this.ws !== ws) return;
          if (!opened) {
            this.finishOpening?.(new ConnectionError('bridge_unreachable', UNREACHABLE));
          } else {
            this.fail(this.ready ? '连接已断开；设备停止状态未确认' : 'Intiface 连接在握手时断开了。');
          }
        };
        await new Promise((resolve, reject) => {
          const finish = error => {
            clearTimeout(timer); this.finishOpening = null;
            if (error) reject(error); else resolve();
          };
          const timer = setTimeout(() => finish(new ConnectionError('bridge_timeout', '连接 Intiface Central 超时。请确认同一台设备上的 App 已点 ▶。')), 4000);
          this.finishOpening = finish;
          ws.onopen = () => { opened = true; finish(); };
          ws.onerror = () => finish(new ConnectionError('bridge_unreachable', UNREACHABLE));
          this.notify('正在连接本机 Intiface…');
        });
        ws.onopen = ws.onerror = null;
        if (this.ws !== ws) throw Error('连接已取消');
        const info = await this.request('RequestServerInfo', { ClientName: 'Roche Device Link', MessageVersion: 3 }, 'ServerInfo');
        if (info.MessageVersion !== 3) throw new ConnectionError('bridge_protocol_error', '已连到本机服务，但它没有确认支持 Intiface v3 协议。');
        await this.refresh();
        if (this.ws !== ws) throw Error('连接已取消');
        this.maxPingTime = Number(info.MaxPingTime) || 0;
        if (this.maxPingTime > 0) this.ping = setInterval(() => {
          this.request('Ping').catch(error => { if (this.ws === ws) this.fail(error.message); });
        }, Math.max(1, Math.floor(this.maxPingTime / 3)));
        this.ready = true;
        this.notify('已连接 Intiface');
      } catch (error) {
        let failure = error;
        if (error.name === 'SecurityError') {
          failure = new ConnectionError('browser_blocked', '浏览器拦截了本机连接。请在电脑上用 Edge 或 Chrome 打开 Roche 并启动 Intiface。');
        } else if (ws && this.ws === ws && !(error instanceof ConnectionError)) {
          failure = new ConnectionError('bridge_protocol_error', '已打开本机连接，但 Intiface 没有完成握手。');
        }
        if (!ws || this.ws === ws) this.fail(failure.message);
        throw failure;
      }
    }
    async connectPreferred(options) {
      try {
        await this.connect(this.preferredEndpoint, options);
      } catch (error) {
        if (this.preferredEndpoint !== DEFAULT_ENDPOINT || !['bridge_unreachable', 'bridge_timeout'].includes(error.code)) throw error;
        await this.connect(IPV6_ENDPOINT, options);
      }
    }
    async refresh() { return this.request('RequestDeviceList', {}, 'DeviceList'); }
    async scan() {
      if (!this.ready) throw Error('请先连接');
      if (this.scanning) return;
      const ws = this.ws;
      this.scanning = true;
      try {
        await this.request('StartScanning');
        if (this.ws !== ws || !this.scanning) return;
        this.notify('正在扫描设备…');
        this.scanTimer = setTimeout(() => {
          this.request('StopScanning').then(
            () => { if (this.ws === ws) this.finishScan(); },
            error => { if (this.ws === ws) this.finishScan(error.message); }
          );
        }, 10000);
      } catch (error) {
        if (this.ws === ws) this.finishScan(error.message);
        throw error;
      }
    }
    finishScan(message) {
      if (!this.scanning) return;
      this.scanning = false;
      clearTimeout(this.scanTimer);
      this.notify(message || (this.devices.size ? '扫描结束，已识别到设备' : '扫描结束，未识别到设备'));
    }
    features(device) {
      return (device.DeviceMessages?.ScalarCmd || []).map((f, index) => ({ ...f, index }))
        .filter(f => f.ActuatorType === 'Vibrate');
    }
    async test(deviceIndex, featureIndex) {
      if (!this.ready || this.active) throw Error('尚未就绪或已有测试进行中');
      if (!(this.maxPingTime > 0 && this.maxPingTime <= 5000))
        throw Error('服务器未报告 5 秒以内的心跳超时保护，暂不启用动作测试');
      const device = this.devices.get(deviceIndex);
      if (!device || !this.features(device).some(f => f.index === featureIndex))
        throw Error('设备或振动通道已失效；本版不控制伸缩、旋转或其他通道');
      this.active = true; this.notify('已发送短时测试请求');
      this.stopTimer = setTimeout(() => this.stop().catch(() => {}), 1000);
      try {
        await this.request('ScalarCmd', { DeviceIndex: deviceIndex,
          Scalars: [{ Index: featureIndex, Scalar: 0.1, ActuatorType: 'Vibrate' }] });
      } catch (error) { await this.stop().catch(() => {}); throw error; }
    }
    async stop() {
      clearTimeout(this.stopTimer);
      try { await this.request('StopAllDevices'); this.active = false; this.notify('服务器已确认停止请求；未读取物理状态'); }
      catch (error) { this.fail('停止未确认：' + error.message + '；请使用设备实体开关'); throw error; }
    }
    fail(message) {
      const ws = this.ws; this.ws = null; this.ready = false; this.active = false;
      this.fromChat = false; this.scanning = false;
      this.finishOpening?.(Error(message));
      clearInterval(this.ping); clearTimeout(this.stopTimer); clearTimeout(this.scanTimer);
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(Error(message)); }
      this.pending.clear(); this.devices.clear(); this.maxPingTime = 0;
      if (ws) { ws.onopen = ws.onclose = ws.onerror = ws.onmessage = null; ws.close(); }
      this.notify(message);
    }
    async disconnect() {
      let message = '已断开连接';
      if (this.ready && (!this.fromChat || this.active)) {
        try { await this.stop(); }
        catch { message = '连接关闭；设备停止未确认，请检查实体开关'; }
      }
      this.fail(message);
    }
  }
  class ConnectionDiagnostics {
    constructor(link, changed = () => {}, now = () => new Date().toISOString()) {
      this.link = link; this.changed = changed; this.now = now;
      this.records = []; this.nextId = 1;
    }
    snapshot() {
      const link = this.link;
      return {
      observedAt: this.now(), source: 'local-plugin-state', liveDeviceQuery: false,
      transport: 'intiface-local', bridgeConnected: link.ready,
      scanning: link.scanning,
      devices: [...link.devices.values()].map(d => ({ name: d.DeviceName, index: d.DeviceIndex })),
      officialInviteConnected: false, automaticMotionAvailable: false,
      devicePhysicalStateVerified: false, status: link.status
      };
    }
    begin(tool) {
      const record = { id: this.nextId++, tool, startedAt: this.now(), state: 'running' };
      this.records.push(record);
      if (this.records.length > 40) this.records.shift();
      this.changed(); return record;
    }
    finish(record, outcome) {
      record.state = outcome; record.finishedAt = this.now(); this.changed();
      return { ...record, source: 'plugin-tool-handler' };
    }
  }
  function chatExtension(link, diagnostics = new ConnectionDiagnostics(link)) {
    const snapshot = () => diagnostics.snapshot();
    let connecting;
    return {
      scope: { conversationTypes: ['direct'] },
      contextProvider() {
        return '【设备连接插件】用户在私聊里说「连接设备」时，立即调用 connect_intiface 发起本机连接。不要先让用户打开插件面板或再确认。'
          + '有 scanning=true 时说明正在查找；有 bridgeConnected=true 仅说明连上了 Intiface；用 devices 判断发现了哪些设备。失败时复述 status。get_connection_status 查询状态，stop_devices 请求停止。'
          + '本版未连接小怪兽官方邀请，也不能自动启动设备。以下只是上下文中的本地状态快照，不代表调用过工具。'
          + '只有执行工具才会生成带编号和时间的 receipt；界面可核对该记录。不得编造 receipt 或声称重新查询了硬件。停止请求确认不等于物理停止验证。'
          + JSON.stringify(snapshot());
      },
      tools: [
        { id: 'get_connection_status', description: '查询设备连接插件的真实状态。不建立连接、不执行动作；官方邀请线路尚未接入。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          execute() {
            const record = diagnostics.begin('get_connection_status');
            return { ...snapshot(), receipt: diagnostics.finish(record, 'completed') };
          } },
        { id: 'stop_devices', description: '向当前已连接的本机 Intiface 请求停止全部设备。不打开官方邀请、不启动任何动作。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          async execute() {
            const record = diagnostics.begin('stop_devices');
            const finish = result => ({ ...result, receipt: diagnostics.finish(record, result.ok ? 'acknowledged' : 'failed') });
            if (!link.ready) return finish({ ok: false, reason: 'not_connected', stopRequestAcknowledged: false, devicePhysicalStateVerified: false });
            try {
              await link.stop();
              return finish({ ok: true, stopRequestAcknowledged: true, devicePhysicalStateVerified: false });
            } catch {
              return finish({ ok: false, reason: 'stop_unconfirmed', stopRequestAcknowledged: false, devicePhysicalStateVerified: false });
            }
          } },
        { id: 'connect_intiface', description: '用户在私聊发出「连接设备」时，连接本机 Intiface；设备列表为空时开始搜索，不启动设备。',
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          async execute(_params, context) {
            const record = diagnostics.begin('connect_intiface');
            const result = (state, reason) => ({ ...snapshot(), ok: state === 'connected', reason,
              receipt: diagnostics.finish(record, state) });
            if (context?.conversationType !== 'direct' || !CONNECT_COMMAND.test(String(context.latestUserMessage || '').trim())) {
              return result('failed', 'explicit_request_required');
            }
            if (!connecting) {
              connecting = (async () => {
                if (!link.ready) await link.connectPreferred({ fromChat: true });
                if (!link.devices.size) {
                  try { await link.scan(); }
                  catch { return 'scan_failed'; }
                }
              })().finally(() => { connecting = null; });
            }
            try {
              const reason = await connecting;
              return link.ready ? result('connected', reason) : result('failed', 'bridge_disconnected');
            } catch (error) {
              return result('failed', error.code || 'bridge_disconnected');
            }
          } }
      ]
    };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { DeviceLink, ConnectionDiagnostics, chatExtension }; return; }
  if (!window.RochePlugin?.register) return;
  let root, watchingPage = false;
  const link = new DeviceLink(window.WebSocket, () => update());
  try {
    const savedAddress = window.localStorage?.getItem(ENDPOINT_SETTING);
    if (savedAddress) link.preferredEndpoint = DeviceLink.endpoint(savedAddress);
  } catch {}
  function saveAddress(value) {
    link.preferredEndpoint = DeviceLink.endpoint(value.trim());
    try { window.localStorage?.setItem(ENDPOINT_SETTING, link.preferredEndpoint); } catch {}
  }
  const diagnostics = new ConnectionDiagnostics(link, () => update());
  const run = fn => Promise.resolve().then(fn).catch(error => link.notify(error.message));
  function update() {
    if (watchingPage !== Boolean(link.ws)) {
      watchingPage = Boolean(link.ws);
      const method = watchingPage ? 'addEventListener' : 'removeEventListener';
      document[method]('visibilitychange', hidden);
      window[method]('pagehide', leaving);
      if (watchingPage && document.hidden) hidden();
    }
    if (!root) return;
    root.querySelector('[data-status]').textContent = link.status;
    root.querySelector('[data-summary]').textContent = `本机桥接：${link.ready ? '已连接' : '未连接'} · 桥接报告的设备：${link.devices.size} · 官方邀请：未接入`;
    const records = root.querySelector('[data-records]'); records.replaceChildren();
    const labels = { running: '正在执行', connected: '已连接到 Intiface', completed: '查询完成', acknowledged: '服务器已确认请求', failed: '未成功' };
    for (const record of [...diagnostics.records].reverse()) {
      const item = document.createElement('li');
      item.textContent = `#${record.id} ${record.tool} · ${labels[record.state]} · ${record.finishedAt || record.startedAt}`;
      records.append(item);
    }
    root.querySelector('[data-no-records]').hidden = diagnostics.records.length > 0;
    root.querySelector('[data-connect]').disabled = !!link.ws;
    root.querySelector('[data-scan]').disabled = !link.ready;
    root.querySelector('[data-refresh]').disabled = !link.ready;
    const list = root.querySelector('[data-devices]'); list.replaceChildren();
    if (!link.devices.size) { const p = document.createElement('p'); p.textContent = '尚未识别到设备。兼容性待确认。'; list.append(p); }
    for (const device of link.devices.values()) {
      const card = document.createElement('section'), name = document.createElement('h3');
      name.textContent = device.DeviceDisplayName || device.DeviceName || '未命名设备'; card.append(name);
      const features = link.features(device);
      const info = document.createElement('p');
      info.textContent = features.length ? `识别到 ${features.length} 个振动通道` : '已识别设备，但本版本没有可测试的振动通道'; card.append(info);
      for (const feature of features) {
        const button = document.createElement('button');
        button.textContent = `${feature.FeatureDescriptor || '通道 ' + feature.index} · 10% 测试 1 秒`;
        button.disabled = link.active || !(link.maxPingTime > 0 && link.maxPingTime <= 5000);
        button.onclick = () => { if (window.confirm('请确认设备处于可观察的测试状态。发送一次 10% 振动测试，1 秒后请求停止？')) run(() => link.test(device.DeviceIndex, feature.index)); };
        card.append(button);
      }
      list.append(card);
    }
    root.querySelector('[data-watchdog]').textContent = link.ready
      ? (link.maxPingTime > 0 ? `服务器心跳超时：${link.maxPingTime} 毫秒` : '服务器未启用心跳超时保护，动作测试不可用') : '';
  }
  function hidden() { if (document.hidden && link.ws) run(() => link.disconnect()); }
  function leaving() { link.fail('页面已关闭；请确认设备状态'); }
  window.RochePlugin.register({
    id: 'roche-device-link', name: '设备连接', version: '0.3.1',
    chat: chatExtension(link, diagnostics),
    apps: [{ id: 'roche-device-link-app', name: '设备连接', icon: 'bluetooth',
      mount(container) {
        root = container;
        root.innerHTML = `<style>.rdl{padding:20px;font:15px/1.6 system-ui;color:#202534;background:#f5f7fa;min-height:100%;box-sizing:border-box}.rdl h2{margin:0 0 8px}.rdl p{overflow-wrap:anywhere}.rdl button,.rdl input{font:inherit;border:1px solid #c9d1de;border-radius:12px;padding:10px;margin:4px 4px 4px 0;max-width:100%;box-sizing:border-box}.rdl input{width:100%}.rdl button{background:white;color:#202534}.rdl button:disabled{opacity:.45}.rdl .stop{background:#ad2337;color:white;width:100%;font-weight:700}.rdl section{padding:14px;background:white;border-radius:14px;margin-top:12px}.rdl small{color:#586475}</style>
          <main class="rdl"><h2>设备连接</h2><small>0.3.1 · 在聊天里说「连接设备」</small>
          <p data-summary></p>
          <section><h3>工具调用记录</h3><p data-no-records>本次加载还没有工具调用。角色回复文字不代表执行了工具。</p><ol data-records></ol><small>仅记录最近 40 次插件工具执行；刷新 Roche 后清空。这里不证明设备有物理响应。</small></section>
          <p data-status role="status" aria-live="polite"></p><label>本机连接地址<input data-address spellcheck="false"></label>
          <button data-connect>连接</button><button data-disconnect>断开</button><button data-scan>扫描 10 秒</button><button data-refresh>刷新设备</button>
          <p data-watchdog></p><button class="stop" data-stop>停止全部设备</button><div data-devices></div>
          <p>聊天发起的连接会在 Roche 前台时保持。切到后台时会断开。进行手动测试时，离开此页面也会尝试停止并断开。</p>
          <small>需要先在同一部设备启动 Intiface Central。尚未接入小怪兽官方邀请。</small></main>`;
        const address = root.querySelector('[data-address]');
        address.value = link.preferredEndpoint;
        address.onchange = () => run(() => saveAddress(address.value));
        root.querySelector('[data-connect]').onclick = () => run(() => {
          saveAddress(address.value);
          return link.connectPreferred();
        });
        root.querySelector('[data-disconnect]').onclick = () => run(() => link.disconnect());
        root.querySelector('[data-scan]').onclick = () => run(() => link.scan());
        root.querySelector('[data-refresh]').onclick = () => run(() => link.refresh());
        root.querySelector('[data-stop]').onclick = () => run(() => link.stop());
        update();
      },
      unmount() {
        root = null;
        if (link.ws && (!link.fromChat || link.active)) run(() => link.disconnect());
      }
    }]
  });
})();
