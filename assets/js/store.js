/**
 * 行测经纬 · 记录存储
 * 电脑工作台：写入项目内的「学习记录/当前进度.json」；在线静态站：写入当前浏览器 localStorage。
 * 两端始终保留一份 localStorage 镜像，作为断网或服务暂不可用时的缓冲。
 */
import { APP_ID, RECORD_SCHEMA, createEmptyState, normalizeState } from './domain.js';

export const LOCAL_KEY = 'xingce-jingwei/records-v1';
const APP_VERSION = '1.0.0';

function readLocal() {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocal(state) {
  localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
}

async function fetchWithTimeout(url, options = {}, ms = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

export class RecordStore {
  constructor({ banks, state, mode }) {
    this.banks = banks;
    this.state = state;
    this.mode = mode;
    this.status = 'saved';
    this.lastError = '';
    this.lastSavedAt = state.savedAt || Date.now();
    this.dirty = false;
    this.timer = null;
    this._savePromise = null;
    this._listeners = new Set();
    this.loadWarning = '';
  }

  static async connect(banks) {
    let mode = 'browser';
    let rawInitial = null;
    let loadWarning = '';
    const proto = location.protocol;
    // 只有本机地址才探测电脑工作台 API；GitHub Pages 等静态托管直接使用浏览器存储，
    // 避免在公开站点留下必然 404 的 api/health 控制台报错。
    const host = location.hostname.toLowerCase();
    const isLocalWorktable = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]' || host.endsWith('.localhost');
    if ((proto === 'http:' || proto === 'https:') && isLocalWorktable) {
      try {
        const health = await fetchWithTimeout('api/health', { headers: { Accept: 'application/json' } }, 1400);
        if (health.ok) {
          const info = await health.json();
          if (info?.app === APP_ID && info?.storage === 'disk') mode = 'disk';
        }
      } catch {
        // 静态托管没有 API，正常回退到浏览器存储。
      }
    }
    if (mode === 'disk') {
      try {
        const response = await fetchWithTimeout('api/state', { headers: { Accept: 'application/json' } }, 3000);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        rawInitial = payload.state;
      } catch (error) {
        loadWarning = '未能读取电脑工作台中的进度，暂时载入浏览器镜像。';
        rawInitial = readLocal();
        mode = rawInitial ? 'browser' : 'disk';
      }
    } else {
      rawInitial = readLocal();
    }
    let state;
    try {
      state = rawInitial ? normalizeState(rawInitial, banks) : createEmptyState(banks);
    } catch (error) {
      loadWarning = '原有记录格式无法读取，已建立新记录。原浏览器存储未被删除。';
      state = createEmptyState(banks);
    }
    const store = new RecordStore({ banks, state, mode });
    store.loadWarning = loadWarning;
    if (mode === 'disk') {
      try {
        writeLocal(state);
      } catch {
        // 镜像失败不影响磁盘保存。
      }
    }
    return store;
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit() {
    for (const listener of this._listeners) listener(this);
  }

  _setStatus(status) {
    this.status = status;
    this._emit();
  }

  /** 修改 state 后调用。delay 毫秒内合并多次写入；delay=0 立即保存。 */
  commit({ delay = 320 } = {}) {
    this.state.updatedAt = Date.now();
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = null;
    this._setStatus('saving');
    if (delay <= 0) return this.flush();
    this.timer = setTimeout(() => {
      this.flush().catch(() => {});
    }, delay);
    return Promise.resolve();
  }

  async flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (this._savePromise) return this._savePromise;
    if (!this.dirty && this.status === 'saved') return;
    this._savePromise = this._saveLoop();
    try {
      await this._savePromise;
    } finally {
      this._savePromise = null;
    }
    if (this.dirty && this.status === 'saving' && !this.timer) return this.flush();
  }

  async _saveLoop() {
    while (this.dirty) {
      this.dirty = false;
      this._setStatus('saving');
      try {
        if (this.mode === 'disk') {
          const response = await fetchWithTimeout(
            'api/state',
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ state: this.state }),
            },
            5500,
          );
          if (!response.ok) {
            let message = `保存失败（HTTP ${response.status}）`;
            try {
              const info = await response.json();
              if (info?.error) message = info.error;
            } catch {
              // 保留默认错误信息。
            }
            throw new Error(message);
          }
          const result = await response.json();
          if (!result?.ok) throw new Error(result?.error || '电脑工作台没有确认保存');
          this.state.revision = Number(result.revision) || this.state.revision + 1;
          this.state.savedAt = Number(result.savedAt) || Date.now();
          this.lastSavedAt = this.state.savedAt;
          try {
            writeLocal(this.state);
          } catch {
            // 浏览器镜像不可用（如隐私模式或配额已满）不影响已经落盘的保存。
          }
        } else {
          this.state.revision += 1;
          this.state.savedAt = Date.now();
          this.lastSavedAt = this.state.savedAt;
          writeLocal(this.state);
        }
        this.lastError = '';
        if (!this.dirty) {
          this._setStatus('saved');
          break;
        }
      } catch (error) {
        this.dirty = true;
        this.lastError =
          error?.name === 'AbortError' ? '保存超时，请确认电脑工作台仍在运行' : String(error?.message || error);
        this._setStatus('error');
        throw error;
      }
    }
  }

  retry() {
    if (this.status === 'saving') return Promise.resolve();
    this.dirty = true;
    this._setStatus('saving');
    return this.flush().catch(() => {});
  }

  replaceState(nextState, { immediate = true } = {}) {
    this.state = nextState;
    for (const listener of this._listeners) listener(this);
    return this.commit({ delay: immediate ? 0 : 320 });
  }
}

export function storageDescription(mode) {
  return mode === 'disk'
    ? {
        title: '电脑工作台 · 自动写入项目文件夹',
        body: '作答、笔记、收藏和标答补录会自动保存在「学习记录/当前进度.json」，并保留历史快照。定期把整个「行测经纬」文件夹同步到夸克即可。',
        badge: '磁盘实时保存',
      }
    : {
        title: '在线版 · 保存在当前浏览器',
        body: '在线静态站不会把个人作答上传到 GitHub，记录只留在当前浏览器。请定期在「数据与设置」导出学习备份；如需自动写入文件夹，请用电脑上的「启动行测经纬.cmd」。',
        badge: '本机浏览器保存',
      };
}

export { APP_VERSION, RECORD_SCHEMA };
