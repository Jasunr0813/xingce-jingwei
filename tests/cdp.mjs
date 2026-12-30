/**
 * 行测经纬 · 轻量 Chrome DevTools Protocol 测试驱动
 * 不依赖 npm 包：Node 22+ 自带 fetch / WebSocket；需要预先启动带 --remote-debugging-port=9222 的 Chrome。
 */
export const CDP_URL = process.env.CDP_URL || 'http://127.0.0.1:9222';

export class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    this.failedRequests = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve(this));
      this.ws.addEventListener('error', (event) => reject(new Error(`CDP 连接失败：${event.message || 'WebSocket error'}`)));
      this.ws.addEventListener('message', (event) => this.#onMessage(event));
    });
  }

  #onMessage(event) {
    const msg = JSON.parse(event.data);
    if (msg.id) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error) pending.reject(new Error(`${pending.method}: ${msg.error.message}`));
      else pending.resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      this.exceptions.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'unknown exception');
    }
    if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      this.consoleErrors.push(`${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      this.consoleErrors.push(`log: ${msg.params.entry.text}`);
    }
    if (msg.method === 'Network.loadingFailed' && !msg.params.canceled && !String(msg.params.errorText).includes('ERR_ABORTED')) {
      this.failedRequests.push(`${msg.params.errorText} (${msg.params.type})`);
    }
    for (const listener of this.listeners.get(msg.method) || []) listener(msg.params);
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(listener);
    return () => this.listeners.get(method)?.delete(listener);
  }

  once(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`等待事件超时：${method}`));
      }, timeout);
      const off = this.on(method, (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(`页面求值失败：${result.exceptionDetails.exception?.description || result.exceptionDetails.text}\n${expression.slice(0, 300)}`);
    return result.result?.value;
  }

  async waitFor(expression, { timeout = 12000, interval = 100, label = expression } = {}) {
    const end = Date.now() + timeout;
    let lastError = null;
    while (Date.now() < end) {
      try {
        if (await this.eval(`Boolean(${expression})`)) return true;
      } catch (error) {
        lastError = error;
      }
      await new Promise((r) => setTimeout(r, interval));
    }
    throw new Error(`等待条件超时：${label}${lastError ? `（${lastError.message}）` : ''}`);
  }

  async navigate(url) {
    const loaded = this.once('Page.loadEventFired').catch(() => {});
    await this.send('Page.navigate', { url });
    await loaded;
  }

  async reload() {
    const loaded = this.once('Page.loadEventFired').catch(() => {});
    await this.send('Page.reload', { ignoreCache: true });
    await loaded;
  }

  async click(selector) {
    const ok = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
    if (!ok) throw new Error(`找不到可点击元素：${selector}`);
  }

  async clickAt(selector) {
    const rect = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'center', inline:'center'}); const r = el.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2, w:r.width, h:r.height}; })()`);
    if (!rect || !rect.w || !rect.h) throw new Error(`元素不可见或不存在：${selector}`);
    const base = { x: Math.round(rect.x), y: Math.round(rect.y), button: 'left', clickCount: 1 };
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: base.x, y: base.y });
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  }

  async fill(selector, value) {
    const ok = await this.eval(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value').set; setter.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
    if (!ok) throw new Error(`找不到输入元素：${selector}`);
  }

  async press(key, { code, modifiers = 0 } = {}) {
    const keyMap = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Tab: 9, ' ': 32 };
    const codeMap = { Enter: 'Enter', Escape: 'Escape', ArrowDown: 'ArrowDown', ArrowUp: 'ArrowUp', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Tab: 'Tab', ' ': 'Space' };
    const base = { key, code: code || codeMap[key] || `Key${key.toUpperCase()}`, windowsVirtualKeyCode: keyMap[key] || key.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: keyMap[key] || key.toUpperCase().charCodeAt(0), modifiers };
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: key === 'Enter' ? '\r' : undefined });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }

  async dispatchKey(key, modifiers = []) {
    const text = key.length === 1 ? key : undefined;
    for (const mod of modifiers) {
      const code = { Alt: 1, Control: 2, Meta: 4, Shift: 8 }[mod];
      await this.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: mod, code: mod, modifiers: code });
    }
    await this.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text, unmodifiedText: text });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
  }

  async type(text) {
    await this.send('Input.insertText', { text });
  }

  async screenshot(file, { fullPage = false } = {}) {
    const params = { format: 'png', fromSurface: true };
    if (fullPage) {
      const metrics = await this.send('Page.getLayoutMetrics');
      const size = metrics.cssContentSize || metrics.contentSize;
      params.clip = { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 };
      params.captureBeyondViewport = true;
    }
    const result = await this.send('Page.captureScreenshot', params);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(file, Buffer.from(result.data, 'base64'));
    return file;
  }

  async setViewport(width, height, { mobile = false, deviceScaleFactor = 1 } = {}) {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
    await this.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
    await new Promise((r) => setTimeout(r, 180));
  }

  errors() {
    return [...this.exceptions, ...this.consoleErrors];
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

export async function openPage(url, { width = 1440, height = 1000, mobile = false, deviceScaleFactor = 1 } = {}) {
  const response = await fetch(`${CDP_URL}/json/new?${encodeURIComponent('about:blank')}`, { method: 'PUT' });
  if (!response.ok) throw new Error(`无法新建 CDP 页面：HTTP ${response.status}`);
  const target = await response.json();
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.connect();
  await Promise.all([cdp.send('Page.enable'), cdp.send('Runtime.enable'), cdp.send('Log.enable'), cdp.send('Network.enable')]);
  await cdp.setViewport(width, height, { mobile, deviceScaleFactor });
  await cdp.navigate(url);
  return cdp;
}

export async function closePage(cdp) {
  const id = cdp.wsUrl.split('/').pop();
  cdp.close();
  await fetch(`${CDP_URL}/json/close/${id}`).catch(() => {});
}
