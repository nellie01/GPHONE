/* Roche Device Link 0.5.4 — Intiface and Monster Party invitation clients. */
(() => {
  'use strict';
  const DEFAULT_ENDPOINT = 'ws://127.0.0.1:12345/';
  const IPV6_ENDPOINT = 'ws://[::1]:12345/';
  const ENDPOINT_SETTING = 'roche-device-link:local-address';
  const UNREACHABLE = '没连上 Intiface Central。请确认同一台设备上的 App 已点 ▶。';
  const CONNECT_COMMAND = /^(?:请\s*)?(?:帮我\s*)?(?:重新\s*)?连接设备[。！!]*$/u;
  const INVITE_PATH = '/play/remote/invite/session';
  const SESSION_API = 'https://api.monsterparty.cc/play/v3/remote/session';
  const MAX_FRAME_BYTES = 64 * 1024;
  const TEST_WINDOW_MS = 30000;
  const TEST_DURATION_MS = 600;
  const TEST_PWM = 10;
  const TEST_CHANNEL_NAMES = Object.freeze({ vib: '震动', suck: '吸力' });
  const TEST_REQUEST = /^测试设备(?:\s+([A-Fa-f0-9]{6}))?[。！!]*$/u;

  function officialInviteToken(input) {
    let url;
    try { url = new URL(input.trim()); } catch { throw Error('请粘贴小怪兽分享的官方邀请链接。'); }
    const tokens = url.searchParams.getAll('token');
    if (url.origin !== 'https://www.monsterparty.cc' || url.pathname !== INVITE_PATH ||
        url.username || url.password || tokens.length !== 1 || !/^[A-Za-z0-9_-]{8,256}$/.test(tokens[0])) {
      throw Error('请粘贴小怪兽的官方邀请原链接。微信跳转页需要先打开，复制到达的官方地址。');
    }
    return tokens[0];
  }

  function officialSocketAddress(value) {
    const url = new URL(value);
    const official = ['monsterparty.cc', 'monsterparty.cn'].some(domain =>
      url.hostname === domain || url.hostname.endsWith('.' + domain));
    if (!official || !['wss:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash || url.port) {
      throw Error('官方返回了此版本尚未识别的连接地址。');
    }
    url.protocol = 'wss:';
    if (url.searchParams.get('codec_version') === '2' &&
        (url.searchParams.get('codec') === 'pb' || url.searchParams.get('format') === 'pb')) return url.href;
    const query = url.search.slice(1).split('&').filter(part => {
      const key = new URLSearchParams(part).keys().next().value;
      return key && !['codec', 'format', 'codec_version'].includes(key);
    });
    url.search = [...query, 'codec=pb', 'codec_version=2'].join('&');
    return url.href;
  }

  function varint(value) {
    const bytes = [];
    while (value >= 128) { bytes.push(value % 128 + 128); value = Math.floor(value / 128); }
    bytes.push(value);
    return bytes;
  }

  function bytesField(tag, value) {
    return [...varint(tag * 8 + 2), ...varint(value.length), ...value];
  }

  function readFields(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length > MAX_FRAME_BYTES) throw Error('invalid frame');
    const fields = new Map();
    let offset = 0;
    function integer() {
      let value = 0;
      for (let i = 0; i < 10 && offset < bytes.length; i++) {
        const byte = bytes[offset++];
        value += (byte & 127) * 2 ** (7 * i);
        if (byte < 128) return value;
      }
      throw Error('invalid integer');
    }
    while (offset < bytes.length) {
      const tag = integer();
      const number = Math.floor(tag / 8), wire = tag % 8;
      if (number < 1 || number > 536870911) throw Error('invalid field');
      let value;
      if (wire === 0) value = integer();
      else {
        const size = wire === 2 ? integer() : wire === 1 ? 8 : wire === 5 ? 4 : -1;
        if (size < 0 || size > bytes.length - offset) throw Error('invalid field length');
        value = bytes.subarray(offset, offset + size);
        offset += size;
      }
      if (!fields.has(number)) fields.set(number, []);
      fields.get(number).push(value);
    }
    return fields;
  }

  const first = (fields, tag) => fields.get(tag)?.[0];
  const textField = (fields, tag) => {
    const bytes = first(fields, tag);
    return bytes instanceof Uint8Array ? new TextDecoder('utf-8', { fatal: true }).decode(bytes) : '';
  };
  const nested = (fields, tag) => readFields(first(fields, tag) ?? new Uint8Array());

  function guestId() {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
    let time = Date.now();
    for (let i = 5; i >= 0; i--) { bytes[i] = time % 256; time = Math.floor(time / 256); }
    bytes[6] = (bytes[6] & 15) | 112;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }

  function officialGuestName(value) {
    if (typeof value !== 'string') return 'Roche 访客';
    const name = Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()).slice(0, 18).join('');
    return name ? `${name} · Roche` : 'Roche 访客';
  }

  function joinFrame(id, nickname) {
    const text = (tag, value) => bytesField(tag, new TextEncoder().encode(value));
    return Uint8Array.from(bytesField(2, [
      ...text(1, id), ...text(2, nickname), 56, 1,
      ...text(8, id), ...text(10, 'remote-web')
    ]));
  }

  function officialDevices(fields, tag) {
    return (fields.get(tag) || []).map(bytes => {
      const device = readFields(bytes);
      const channels = (device.get(5) || []).map(component => {
        const fields = readFields(component);
        return { type: textField(fields, 1), enabled: first(fields, 2) === 1 };
      });
      const connectionFlags = channels.filter(channel => channel.type === '__mp_device_connected__');
      // A blank or zero-valued group field does not describe a grouped device.
      const groupMembers = device.get(8) || [];
      const grouped = [6, 7].some(tag => first(device, tag) > 0) ||
        groupMembers.some(value => value instanceof Uint8Array ? value.some(byte => byte !== 0) : value > 0);
      return { id: first(device, 1), product: first(device, 2), variant: first(device, 3),
        online: connectionFlags.every(flag => flag.enabled), grouped,
        channels: channels.filter(channel => channel.type !== '__mp_device_connected__') };
    });
  }

  function vibrationFrame(id, speeds) {
    const device = [8, ...varint(id)];
    // Per-channel PWM; preserve the device's declared component order.
    return Uint8Array.from(bytesField(4, [...device, ...bytesField(2, speeds.flatMap(varint))]));
  }

  class OfficialInviteConnection {
    constructor({ Socket = globalThis.WebSocket, fetchSession = globalThis.fetch, changed = () => {}, makeGuestId = guestId } = {}) {
      this.Socket = Socket; this.fetchSession = fetchSession; this.changed = changed; this.makeGuestId = makeGuestId;
      this.status = '未添加官方邀请'; this.deviceCount = 0; this.deviceCountKnown = false; this.ready = false;
      this.foreground = true; this.resumePending = false; this.ended = false;
      this.devices = []; this.testStatus = '';
    }
    notify(message) { this.status = message; this.changed(); }
    setInvite(value) {
      const token = officialInviteToken(value);
      if (this.session || this.resumePending) this.disconnect();
      this.token = token;
      this.guest = this.route = null;
      this.ended = false;
      this.notify('已记住邀请。现在可以在私聊里说「连接设备」。');
    }
    clear() {
      this.token = null;
      this.guest = this.route = null;
      this.ended = false;
      this.disconnect('已清除邀请');
    }
    connect({ resume = false, characterName } = {}) {
      if (!this.token) return Promise.reject(Error('请先在设备连接里粘贴官方邀请。'));
      if (this.ended) return Promise.reject(Error(this.status));
      if (this.session) return this.session.result;
      this.guest ??= this.makeGuestId();
      if (!resume || !this.guestName) this.guestName = officialGuestName(characterName);
      const session = { controller: new AbortController(), guest: this.guest, nickname: this.guestName,
        snapshotSeen: false, guestSeen: false, guestOnline: false, hostOnline: null, scene: 0 };
      session.result = new Promise((resolve, reject) => { session.resolve = resolve; session.reject = reject; });
      this.session = session;
      session.deadline = setTimeout(() => this.end(session, '官方邀请连接超时，请确认邀请仍然有效。', { recover: true }), 12000);
      this.notify(resume ? '正在恢复官方邀请…' : '正在连接小怪兽官方邀请…');
      if (this.session === session) this.open(session, this.token, resume ? this.route : null);
      return session.result;
    }
    async open(session, token, route) {
      try {
        if (!route) {
          const url = new URL(SESSION_API);
          url.searchParams.set('token', token);
          const response = await this.fetchSession(url.href, {
            signal: session.controller.signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'
          });
          if (this.session !== session) return;
          if (!response.ok) {
            this.end(session, '小怪兽没有接受这个邀请。请在官方 App 里确认邀请还开着，或生成一条新邀请。');
            return;
          }
          const payload = (await response.json())?.data;
          if (this.session !== session) return;
          if (!payload || typeof payload.session_id !== 'string' || !payload.session_id.trim() || typeof payload.ws_endpoint !== 'string') {
            this.end(session, '无法读取官方会话。请确认邀请仍然有效。');
            return;
          }
          let endpoint;
          try { endpoint = officialSocketAddress(payload.ws_endpoint); }
          catch { this.end(session, '官方返回了此版本尚未识别的连接地址。'); return; }
          route = { id: payload.session_id.trim(), endpoint };
          this.route = route;
        }
        session.id = route.id;
        const socket = session.socket = new this.Socket(route.endpoint);
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => {
          if (this.session !== session) return;
          try { socket.send(joinFrame(session.guest, session.nickname)); session.joinSent = true; }
          catch { this.end(session, '无法发送官方会话连接请求。'); }
        };
        socket.onmessage = event => this.receive(session, event.data);
        socket.onerror = () => this.end(session, '官方会话连接失败。请确认邀请仍在开启。', { recover: true });
        socket.onclose = () => this.end(session, '官方会话已断开。', { recover: true });
      } catch {
        this.end(session, '没能连接小怪兽官方服务，请稍后重试。', { recover: true });
      }
    }
    setForeground(visible) {
      if (this.foreground === visible) return;
      this.foreground = visible;
      const session = this.session;
      if (!visible) {
        if (!session) return;
        this.cancelTest('Roche 切到后台。');
        this.resumePending = true;
        this.ready = false;
        this.deviceCountKnown = false;
        clearTimeout(session.heartbeat);
        session.heartbeat = null;
        this.notify('Roche 在后台，回来后会检查官方会话。');
      } else if (this.resumePending) {
        if (!session) { this.resumeInvite(); return; }
        session.guestOnline = false;
        session.hostOnline = null;
        session.controlMode = null;
        this.watchHeartbeat(session, 4000);
        this.notify('正在等怪兽派对重新确认访客在线…');
      }
    }
    watchHeartbeat(session, delay = 6000) {
      clearTimeout(session.heartbeat);
      session.heartbeat = setTimeout(() => {
        this.end(session, '已断开：小怪兽会话没有继续回应。', { recover: true });
      }, delay);
    }
    resumeInvite() {
      this.resumePending = false;
      this.connect({ resume: true }).catch(() => {});
    }
    receive(session, data) {
      if (this.session !== session || !session.joinSent) return;
      try {
        if (!(data instanceof ArrayBuffer)) throw Error('nonbinary frame');
        const event = readFields(new Uint8Array(data));
        if (event.has(10)) {
          session.socket.send(Uint8Array.of(106, 0)); // pong, protobuf field 13
          if (this.foreground && !this.resumePending) this.watchHeartbeat(session);
        } else if (event.has(1)) {
          const error = nested(event, 1);
          if (this.activeTest) this.cancelTest('服务器拒绝了测试请求。');
          if (!session.joined || first(error, 3) === 1) this.end(session, '小怪兽未接受会话，或会话已经结束。');
          return;
        } else if (event.has(3)) {
          const snapshot = nested(event, 3);
          if (textField(snapshot, 1) !== session.id) { this.end(session, '官方返回的会话与邀请不匹配。'); return; }
          session.snapshotSeen = true;
          session.scene = first(snapshot, 2) || 0;
          session.controlMode = first(nested(snapshot, 4), 1) || null;
          if (!snapshot.has(5)) {
            session.hostOnline = null;
            this.devices = []; this.deviceCount = 0; this.deviceCountKnown = false;
          }
          if (!snapshot.has(6)) {
            session.guestSeen = session.guestOnline = false;
            session.echoedNickname = '';
          }
          this.participants(session, snapshot, 5, 6);
        } else if (event.has(2)) {
          this.participants(session, nested(event, 2), 1, 2);
        } else if (event.has(4)) {
          session.scene = first(event, 4);
        } else if (event.has(6)) {
          session.controlMode = first(nested(event, 6), 1) || null;
        } else if (event.has(7) && session.snapshotSeen) {
          this.devices = officialDevices(nested(event, 7), 1);
          this.deviceCount = this.devices.filter(device => device.online).length;
          this.deviceCountKnown = true;
        } else return;
        if (this.session !== session) return;
        const pendingTest = this.activeTest || this.testArm;
        if (pendingTest && this.testTarget()?.fingerprint !== pendingTest.fingerprint) {
          this.cancelTest('会话或设备状态发生变化。');
        }
        if (session.scene === 3 || session.scene === 4) {
          this.ended = true;
          this.end(session, '怪兽派对已结束这场会话。请生成一条新邀请。');
          return;
        }
        if (session.snapshotSeen && session.guestSeen && session.guestOnline) {
          if (!session.joined) {
            clearTimeout(session.deadline);
            session.joined = true;
            session.resolve();
          }
          if (!this.foreground) return;
          if (!this.ready || !session.heartbeat) this.watchHeartbeat(session);
          this.ready = true;
          this.resumePending = false;
          const presence = session.hostOnline === false ? '，邀请方当前离线' : '';
          const devices = !this.deviceCountKnown ? '等待设备状态' : this.deviceCount ? `设备在线：${this.deviceCount}` : '等待设备上线';
          const status = `官方服务器确认访客在线${presence}。${devices}。`;
          if (status !== this.status) this.notify(status);
          else if (event.has(2) || event.has(3) || event.has(4) || event.has(6) || event.has(7)) this.changed();
        } else if (session.snapshotSeen && session.guestSeen && this.foreground) {
          this.ready = false;
          const status = '官方服务器已登记访客，尚未确认进房在线。';
          if (status !== this.status) this.notify(status);
        }
      } catch {
        this.end(session, '官方会话返回了此版本无法识别的消息。');
      }
    }
    participants(session, fields, senderTag, receiverTag) {
      if (fields.has(senderTag)) {
        const host = nested(fields, senderTag);
        session.hostOnline = first(host, 7) === 1;
        this.devices = officialDevices(host, 9);
        this.deviceCount = this.devices.filter(device => device.online).length;
        this.deviceCountKnown = true;
      }
      if (fields.has(receiverTag)) {
        const guest = nested(fields, receiverTag);
        session.guestSeen = textField(guest, 1) === session.guest;
        session.guestOnline = session.guestSeen && first(guest, 7) === 1;
        session.echoedNickname = session.guestSeen ? textField(guest, 2) : '';
      }
      if (session.joined && !session.guestSeen) this.end(session, '官方会话已移除本次连接。请生成一条新邀请。');
    }
    inspectTestTarget() {
      const session = this.session;
      if (!this.ready || !this.foreground || !session?.guestOnline || session.socket?.readyState !== 1) {
        return { message: '请先连接官方邀请。' };
      }
      if (!this.deviceCountKnown || this.deviceCount === 0) return { message: '怪兽派对还没有报告设备在线。' };
      if (session.scene !== 2 || session.controlMode !== 1 || !session.hostOnline) {
        return { message: '请保持怪兽派对房间在线，并使用「异步」模式。' };
      }
      const onlineDevices = this.devices.filter(device => device.online);
      if (onlineDevices.length !== 1) return { message: '只保留一台在线设备后再测试。' };
      const [device] = onlineDevices;
      if (device.grouped) return { message: '怪兽派对把这台设备报告为组合设备，当前只支持单台设备测试。' };
      if (!Number.isInteger(device.id) || device.id < 1 || device.id > 0xffffffff) {
        return { message: '怪兽派对没有提供有效的设备编号。' };
      }
      if (device.channels.length === 0) return { message: '怪兽派对没有报告任何通道。' };
      if (device.channels.length > 4 || device.channels.some(channel => !['vib', 'suck', 'stretch'].includes(channel.type))) {
        return { message: '设备报告了尚未适配的通道组合，测试没有开放。' };
      }
      const vibrationIndex = device.channels.findIndex(channel => channel.type === 'vib' && channel.enabled);
      const channelIndex = vibrationIndex >= 0 ? vibrationIndex
        : device.channels.findIndex(channel => channel.type === 'suck' && channel.enabled);
      if (channelIndex < 0) return { message: '设备没有报告已启用的震动或吸力通道。' };
      const channelName = TEST_CHANNEL_NAMES[device.channels[channelIndex].type];
      const fingerprint = JSON.stringify([device.id, device.product, device.variant, device.channels, channelIndex]);
      return { target: { session, device, channelIndex, channelName, fingerprint } };
    }
    testTarget() {
      return this.inspectTestTarget().target || null;
    }
    testAvailability() {
      return this.inspectTestTarget().message || '';
    }
    testDeviceSummary() {
      if (!this.ready || !this.deviceCountKnown) return '';
      return this.devices.filter(device => device.online).slice(0, 3).map(device => {
        const model = device.product > 0 ? '产品 ' + device.product : '产品编号未报告';
        const channels = device.channels.slice(0, 8).map(channel => {
          const labels = { vib: '震动', stretch: '伸缩', suck: '吸力', rotate: '旋转', electric: '电刺激' };
          const type = Object.hasOwn(labels, channel.type) ? labels[channel.type]
            : (/^[a-z0-9_.-]{1,24}$/i.test(channel.type) ? channel.type : '未知');
          return type + (channel.enabled ? '（开启）' : '（关闭）');
        });
        return model + ' · ' + (channels.length ? channels.join('、') : '未报告通道');
      }).join('；');
    }
    armTest(expectedFingerprint) {
      const target = this.testTarget();
      if (!target || this.activeTest) throw Error(this.testAvailability() || '已有测试正在执行。');
      if (expectedFingerprint && expectedFingerprint !== target.fingerprint) throw Error('通道状态已变化，请重新确认测试。');
      this.clearTestArm();
      const bytes = globalThis.crypto.getRandomValues(new Uint8Array(3));
      const code = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
      const command = '测试设备 ' + code;
      this.testArm = { session: target.session, fingerprint: target.fingerprint, expires: Date.now() + TEST_WINDOW_MS, command };
      this.testArm.timer = setTimeout(() => {
        this.clearTestArm();
        this.testStatus = '授权已过期。';
        this.changed();
      }, TEST_WINDOW_MS);
      this.testStatus = '已授权一次短' + target.channelName + '测试。请在 30 秒内把这条指令发到私聊。';
      this.changed();
    }
    clearTestArm() {
      clearTimeout(this.testArm?.timer);
      this.testArm = null;
    }
    startTest(command) {
      const target = this.testTarget(), arm = this.testArm;
      if (!target) throw Error(this.testAvailability());
      if (this.activeTest || !arm || arm.command !== command || arm.session !== target.session ||
          arm.fingerprint !== target.fingerprint || Date.now() >= arm.expires) {
        throw Error('请先点「授权一次测试」，并发送当前生成的完整测试指令。');
      }
      this.clearTestArm();
      return this.runTest(target);
    }
    startPanelTest(expectedFingerprint) {
      const target = this.testTarget();
      if (!target || this.activeTest) throw Error(this.testAvailability() || '已有测试正在执行。');
      if (expectedFingerprint && expectedFingerprint !== target.fingerprint) throw Error('通道状态已变化，请重新确认测试。');
      this.clearTestArm();
      return this.runTest(target);
    }
    runTest(target) {
      const { session, device, channelIndex, channelName, fingerprint } = target;
      const speeds = device.channels.map((_, index) => index === channelIndex ? TEST_PWM : 0);
      const trial = { socket: session.socket, fingerprint, zero: vibrationFrame(device.id, speeds.map(() => 0)) };
      const result = new Promise(resolve => { trial.resolve = resolve; });
      this.activeTest = trial;
      trial.timer = setTimeout(() => this.finishTest(trial), TEST_DURATION_MS);
      try { trial.socket.send(vibrationFrame(device.id, speeds)); trial.sent = true; }
      catch { this.finishTest(trial, '测试指令未能发送。'); return result; }
      this.testStatus = '已发送一次短' + channelName + '测试，请观察设备。';
      this.changed();
      return result;
    }
    cancelTest(reason) {
      const armed = Boolean(this.testArm);
      this.clearTestArm();
      if (this.activeTest) return this.finishTest(this.activeTest, reason);
      if (armed) this.testStatus = '测试授权已取消。';
      return false;
    }
    finishTest(trial, reason) {
      if (this.activeTest !== trial) return false;
      this.activeTest = null;
      clearTimeout(trial.timer);
      let stopSent = false;
      if (trial.socket.readyState === 1) {
        try { trial.socket.send(trial.zero); stopSent = true; } catch {}
        try { trial.socket.send(Uint8Array.of(50, 0)); stopSent = true; } catch {} // official stop action
      }
      const message = [reason || '测试指令已发送。', stopSent ? '已发送停止请求，请以设备实际反应为准。' : '停止请求未能发送，请使用设备实体开关。'].join('');
      this.testStatus = message;
      trial.resolve({ testCommandSent: Boolean(trial.sent), stopRequestSent: stopSent, interrupted: Boolean(reason), deviceResponded: null, message });
      this.changed();
      return stopSent;
    }
    disconnect(message = '官方邀请已断开') {
      const session = this.session;
      if (session) this.end(session, message, { leave: true });
      else { this.resumePending = false; this.notify(message); }
    }
    end(session, message, { leave = false, recover = false } = {}) {
      if (this.session !== session) return;
      this.cancelTest('官方会话已断开。');
      this.resumePending = recover && this.resumePending;
      this.session = null; this.ready = false; this.devices = []; this.deviceCount = 0; this.deviceCountKnown = false;
      clearTimeout(session.deadline); clearTimeout(session.heartbeat);
      session.controller.abort();
      const socket = session.socket;
      if (socket) {
        socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
        if (leave && session.joinSent && socket.readyState === 1) {
          try { socket.send(Uint8Array.of(26, 0)); } catch {} // leave, protobuf field 3
        }
        socket.close();
      }
      session.reject(Error(message));
      if (this.resumePending && this.foreground) this.resumeInvite();
      else this.notify(this.resumePending ? '官方连接暂时中断，回到 Roche 后会尝试恢复。' : message);
    }
  }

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
    constructor(link, changed = () => {}, now = () => new Date().toISOString(), official = null) {
      this.link = link; this.changed = changed; this.now = now;
      this.official = official;
      this.records = []; this.nextId = 1;
    }
    snapshot() {
      const link = this.link;
      return {
      observedAt: this.now(), source: 'local-plugin-state', liveDeviceQuery: false,
      transport: 'intiface-local', bridgeConnected: link.ready,
      scanning: link.scanning,
      devices: [...link.devices.values()].map(d => ({ name: d.DeviceName, index: d.DeviceIndex })),
      officialInviteConfigured: Boolean(this.official?.token), officialInviteConnected: Boolean(this.official?.ready),
      officialVisitorName: this.official?.session?.echoedNickname || this.official?.session?.nickname || '',
      officialHostOnline: this.official?.session?.hostOnline ?? null,
      officialDeviceCountKnown: Boolean(this.official?.ready && this.official.deviceCountKnown),
      officialDeviceCount: this.official?.ready && this.official.deviceCountKnown ? this.official.deviceCount : 0,
      officialTestAvailable: Boolean(this.official?.testTarget()),
      officialTestArmed: Boolean(this.official?.testArm && Date.now() < this.official.testArm.expires),
      officialStatus: this.official?.status || '',
      devicePhysicalStateVerified: false, status: link.status
      };
    }
    begin(tool) {
      const record = { id: this.nextId++, tool, startedAt: this.now(), state: 'running' };
      this.records.push(record);
      if (this.records.length > 40) this.records.shift();
      this.changed(); return record;
    }
    finish(record, outcome, detail) {
      record.state = outcome; record.finishedAt = this.now();
      if (detail) record.detail = detail;
      this.changed();
      return { ...record, source: 'plugin-tool-handler' };
    }
  }
  function chatExtension(link, diagnostics = new ConnectionDiagnostics(link), official = diagnostics.official) {
    const snapshot = () => diagnostics.snapshot();
    let connecting, latestTest;
    const canConnect = context => context?.conversationType === 'direct' && CONNECT_COMMAND.test(String(context.latestUserMessage || '').trim());
    const testRequest = context => context?.conversationType === 'direct'
      ? TEST_REQUEST.exec(String(context.latestUserMessage || '').trim()) : null;
    function testFailure(message) {
      const record = diagnostics.begin('test_official_device');
      return { testCommandSent: false, deviceResponded: null, message, receipt: diagnostics.finish(record, 'failed', message) };
    }
    function executeTest(context) {
      const match = testRequest(context);
      if (!match?.[1]) return Promise.resolve(testFailure('请把「授权一次测试」后生成的完整指令发到私聊。'));
      const command = '测试设备 ' + match[1].toUpperCase();
      const conversation = context.conversationId;
      if (latestTest?.command === command && latestTest.conversation === conversation) return latestTest.result;
      if (official.testArm?.command !== command) {
        return Promise.resolve(testFailure('这条测试指令已经使用或过期，请重新授权。'));
      }
      const record = diagnostics.begin('test_official_device');
      const result = (async () => {
        try {
          const sent = await official.startTest(command);
          return { ...sent, receipt: diagnostics.finish(record, sent.testCommandSent && !sent.interrupted ? 'sent' : 'failed', sent.message) };
        } catch (error) {
          return { testCommandSent: false, deviceResponded: null, message: error.message, receipt: diagnostics.finish(record, 'failed', error.message) };
        }
      })();
      latestTest = { command, conversation, result };
      return result;
    }
    const officialTools = official ? [{
      id: 'connect_official_invite',
      description: '用户在私聊说「连接设备」时，使用已在设备连接页面添加的小怪兽官方邀请并查询设备在线状态。无需 Intiface。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      async execute(_params, context) {
        const record = diagnostics.begin('connect_official_invite');
        const result = (ok, reason, message) => ({ ...snapshot(), ok, reason,
          receipt: diagnostics.finish(record, ok ? 'connected' : reason === 'invite_rechecking' ? 'pending' : 'failed', message) });
        if (!canConnect(context)) return result(false, 'explicit_request_required', '请在私聊里说「连接设备」。');
        try {
          const characterName = context.contact?.displayName || context.contact?.name;
          await official.connect({ characterName });
          const reason = official.resumePending ? 'invite_rechecking' : 'invite_disconnected';
          return result(official.ready, official.ready ? undefined : reason, official.status);
        } catch {
          return result(false, official.token ? 'invite_connection_failed' : 'invite_not_configured',
            official.token ? official.status : '请先在设备连接页面添加官方邀请。');
        }
      }
    }, {
      id: 'test_official_device',
      description: '获取当前一次性测试指令的结果。私聊发送完整指令后，插件会执行一次已授权的设备测试。重复调用只返回该次结果。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      execute(_params, context) { return executeTest(context); }
    }] : [];
    return {
      scope: { conversationTypes: ['direct'] },
      async preflight(context) {
        if (!official || !testRequest(context)) return '';
        const result = await executeTest(context);
        return '【设备连接插件 · 本次测试结果 #' + result.receipt.id + '】' + result.message + ' 请按此结果回复，无需再次执行。';
      },
      contextProvider() {
        const route = official?.token ? '调用 connect_official_invite，按工具返回的 officialStatus 和 officialVisitorName 回复。服务器确认访客在线不等于知道邀请方的 App 显示了什么。只有 officialDeviceCountKnown=true 时才能引用设备数量。'
          : '已有 Intiface 时可调用 connect_intiface。如果用户要用小怪兽官方邀请，引导用户到设备连接页面粘贴链接，别要求发到聊天。';
        return '【设备连接插件】用户在私聊说「连接设备」时，' + route
          + 'Intiface 的 scanning=true 表示正在搜索。bridgeConnected=true 表示连上了 Intiface。get_connection_status 查询两种线路；stop_devices 仅用于本机 Intiface。'
          + '官方线路支持用户授权的一次短测试。用户发送面板生成的完整指令后，插件直接处理并提供本次结果。只有发送了指令才能说已发送，实际反应由用户确认。以下是本地状态快照，不代表调用过工具。'
          + '只有执行工具才会生成带编号和时间的 receipt；界面可核对该记录。不得编造 receipt 或声称重新查询了硬件。停止请求确认不等于物理停止验证。'
          + JSON.stringify(snapshot());
      },
      tools: [
        { id: 'get_connection_status', description: '查询本机 Intiface 和小怪兽官方邀请的状态。不建立连接或启动设备。',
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
            if (!canConnect(context)) {
              return result('failed', 'explicit_request_required');
            }
            if (official?.token) return result('failed', 'official_invite_preferred');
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
          } },
        ...officialTools
      ]
    };
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { DeviceLink, ConnectionDiagnostics, OfficialInviteConnection, chatExtension };
    return;
  }
  if (!window.RochePlugin?.register) return;
  let root, watchingPage = false;
  const link = new DeviceLink(window.WebSocket, () => update());
  const official = new OfficialInviteConnection({ Socket: window.WebSocket, fetchSession: (...args) => window.fetch(...args), changed: () => update() });
  try {
    const savedAddress = window.localStorage?.getItem(ENDPOINT_SETTING);
    if (savedAddress) link.preferredEndpoint = DeviceLink.endpoint(savedAddress);
  } catch {}
  function saveAddress(value) {
    link.preferredEndpoint = DeviceLink.endpoint(value.trim());
    try { window.localStorage?.setItem(ENDPOINT_SETTING, link.preferredEndpoint); } catch {}
  }
  const diagnostics = new ConnectionDiagnostics(link, () => update(), undefined, official);
  const run = fn => Promise.resolve().then(fn).catch(error => link.notify(error.message));
  function update() {
    const shouldWatch = Boolean(link.ws || official.session || official.resumePending);
    if (watchingPage !== shouldWatch) {
      watchingPage = shouldWatch;
      const method = watchingPage ? 'addEventListener' : 'removeEventListener';
      document[method]('visibilitychange', visibility);
      window[method]('pagehide', leaving);
      window[method]('pageshow', returning);
      if (watchingPage) visibility();
    }
    if (!root) return;
    root.querySelector('[data-status]').textContent = link.status;
    root.querySelector('[data-summary]').textContent = `本机桥接：${link.ready ? '已连接' : '未连接'} · 桥接报告的设备：${link.devices.size}`;
    root.querySelector('[data-official-status]').textContent = official.status;
    const guest = official.session?.echoedNickname || official.session?.nickname;
    root.querySelector('[data-official-visitor]').textContent = guest ? `访客名：${guest}` : '';
    root.querySelector('[data-official-connect]').disabled = !official.token || official.ended || Boolean(official.session);
    root.querySelector('[data-official-clear]').disabled = !official.token;
    const { target, message: unavailable = '' } = official.inspectTestTarget();
    const testButton = root.querySelector('[data-test-now]');
    testButton.disabled = Boolean(unavailable || official.activeTest);
    testButton.textContent = target ? '立即测试' + target.channelName : '立即测试';
    root.querySelector('[data-test-blocked]').textContent = unavailable;
    root.querySelector('[data-test-profile]').textContent = official.testDeviceSummary();
    root.querySelector('[data-test-authorize]').disabled = Boolean(unavailable || official.activeTest);
    root.querySelector('[data-test-cancel]').disabled = !(official.testArm || official.activeTest);
    root.querySelector('[data-test-status]').textContent = official.testStatus;
    root.querySelector('[data-test-command]').textContent = official.testArm?.command || '';
    root.querySelector('[data-test-copy]').disabled = !official.testArm;
    const records = root.querySelector('[data-records]'); records.replaceChildren();
    const labels = { running: '正在执行', pending: '正在确认', connected: '已连接', completed: '查询完成', acknowledged: '服务器已确认请求', sent: '已发送', failed: '未成功' };
    for (const record of [...diagnostics.records].reverse()) {
      const item = document.createElement('li');
      item.textContent = `#${record.id} ${record.tool} · ${labels[record.state]} · ${new Date(record.finishedAt || record.startedAt).toLocaleTimeString()}${record.detail ? ' · ' + record.detail : ''}`;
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
  function visibility() {
    official.setForeground(!document.hidden);
    if (document.hidden && link.ws) run(() => link.disconnect());
  }
  function returning(event) {
    if (event.persisted) visibility();
  }
  function leaving(event) {
    if (event?.persisted) official.setForeground(false);
    else if (official.token) official.clear();
    if (link.ws) link.fail('页面已关闭；请确认设备状态');
  }
  window.RochePlugin.register({
    id: 'roche-device-link', name: '设备连接', version: '0.5.4',
    chat: chatExtension(link, diagnostics),
    apps: [{ id: 'roche-device-link-app', name: '设备连接', icon: 'bluetooth',
      mount(container) {
        root = container;
        root.innerHTML = `<style>.rdl{padding:20px;font:15px/1.6 system-ui;color:#202534;background:#f5f7fa;min-height:100%;box-sizing:border-box}.rdl h2{margin:0 0 8px}.rdl p{overflow-wrap:anywhere}.rdl button,.rdl input{font:inherit;border:1px solid #c9d1de;border-radius:12px;padding:10px;margin:4px 4px 4px 0;max-width:100%;box-sizing:border-box}.rdl input{width:100%}.rdl button{background:white;color:#202534}.rdl button:disabled{opacity:.45}.rdl .test-now{background:#235943;color:white;font-weight:700}.rdl .stop{background:#ad2337;color:white;width:100%;font-weight:700}.rdl section{padding:14px;background:white;border-radius:14px;margin-top:12px}.rdl small{color:#586475}.rdl [data-test-blocked]:empty,.rdl [data-test-status]:empty{display:none}</style>
          <main class="rdl"><h2>设备连接</h2><small>0.5.4</small>
          <section><h3>设备测试</h3>
          <p data-test-blocked role="status"></p><p data-test-status role="status" aria-live="polite"></p>
          <small data-test-profile></small>
          <button type="button" class="test-now" data-test-now>立即测试</button><button type="button" data-test-cancel>取消或停止测试</button>
          <p><small>先把设备放在桌上，确保能按到实体开关。按钮会显示本次要测试的通道。</small></p>
          <details><summary>从角色聊天测试</summary>
          <button type="button" data-test-authorize>授权一次测试</button><button type="button" data-test-copy>复制测试指令</button>
          <p data-test-command></p><small>授权后，把复制的完整指令发到私聊。</small></details></section>
          <section><h3>小怪兽官方邀请</h3>
          <p data-official-status role="status" aria-live="polite"></p>
          <p data-official-visitor></p>
          <label>在这里粘贴官方邀请链接<input data-invite type="password" autocomplete="off" spellcheck="false"></label>
          <button data-invite-save>添加邀请</button><button data-official-connect>连接邀请</button><button data-official-clear>清除并断开</button>
          <small>添加后，可以回私聊说「连接设备」。切到别的 App 后，回 Roche 会尝试恢复仍有效的邀请。</small></section>
          <section><h3>工具调用记录</h3><p data-no-records>本次加载还没有工具调用。角色回复文字不代表执行了工具。</p><ol data-records></ol><small>仅记录最近 40 次插件工具执行；刷新 Roche 后清空。这里不证明设备有物理响应。</small></section>
          <details><summary>本机 Intiface</summary><p data-summary></p>
          <p data-status role="status" aria-live="polite"></p><label>本机连接地址<input data-address spellcheck="false"></label>
          <button data-connect>连接</button><button data-disconnect>断开</button><button data-scan>扫描 10 秒</button><button data-refresh>刷新设备</button>
          <p data-watchdog></p><button class="stop" data-stop>停止全部设备</button><div data-devices></div>
          <p>聊天发起的连接会在 Roche 前台时保持。切到后台时会断开。进行手动测试时，离开此页面也会尝试停止并断开。</p>
          <small>仅在使用本机连接时需要 Intiface Central。</small></details></main>`;
        const invite = root.querySelector('[data-invite]');
        root.querySelector('[data-invite-save]').onclick = () => {
          try { official.setInvite(invite.value); invite.value = ''; }
          catch (error) { official.notify(error.message); }
        };
        root.querySelector('[data-official-connect]').onclick = () => official.connect().catch(() => {});
        root.querySelector('[data-official-clear]').onclick = () => { invite.value = ''; official.clear(); };
        root.querySelector('[data-test-now]').onclick = async () => {
          const target = official.testTarget();
          if (!target || !window.confirm('确认设备在桌上，实体开关在手边？确认后立即发送一次短' + target.channelName + '测试。')) return;
          const record = diagnostics.begin('official_panel_test');
          try {
            const result = await official.startPanelTest(target.fingerprint);
            diagnostics.finish(record, result.testCommandSent && !result.interrupted ? 'sent' : 'failed', result.message);
          } catch (error) {
            official.testStatus = error.message;
            diagnostics.finish(record, 'failed', error.message);
          }
        };
        root.querySelector('[data-test-authorize]').onclick = () => {
          const target = official.testTarget();
          if (!target || !window.confirm('设备在桌上，实体开关在手边？授权角色在 30 秒内发一次短' + target.channelName + '测试。')) return;
          try { official.armTest(target.fingerprint); } catch (error) { official.testStatus = error.message; update(); }
        };
        root.querySelector('[data-test-cancel]').onclick = () => { official.cancelTest('已取消测试。'); update(); };
        root.querySelector('[data-test-copy]').onclick = async () => {
          const arm = official.testArm;
          if (!arm) return;
          let message;
          try {
            await window.navigator.clipboard.writeText(arm.command);
            message = '已复制，粘贴到私聊发送即可。';
          } catch { message = '自动复制失败。请手动复制下方完整指令。'; }
          if (official.testArm === arm) { official.testStatus = message; update(); }
        };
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
