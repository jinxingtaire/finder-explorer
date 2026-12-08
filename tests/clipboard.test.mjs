/**
 * 剪贴板复制能力与前端视图点击“路径”交互的端到端回归测试。
 * 使用临时目录中的独立 `pbcopy` 夹具隔离宿主真实剪贴板与持久化配置。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ENTRY = path.resolve(__dirname, '..', 'server', 'index.mjs'); // 被测 MCP Server 入口路径
const RPC_TIMEOUT_MS = 5000; // 单次 JSON-RPC 请求等待上限，单位毫秒，范围 1000-15000
const SCRIPT_TAG_RE = /<script>([\s\S]*?)<\/script>/i; // 提取单文件 MCP App 内联脚本
const ID_ELEMENT_RE = /<([a-z0-9-]+)\b[^>]*\bid="([^"]+)"[^>]*>/gi; // 提取 HTML 中带 id 的挂载节点

/**
 * 创建隔离的临时测试夹具目录与模拟 `pbcopy` 可执行脚本。
 * @returns {{rootDir: string, binDir: string, dataDir: string, clipFile: string, envFile: string, modeFile: string, cleanup: () => void}} 夹具句柄。
 */
function createClipboardFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-explorer-test-'));
  const binDir = path.join(rootDir, 'bin');
  const dataDir = path.join(rootDir, 'data');
  const clipFile = path.join(rootDir, 'clipboard.txt');
  const envFile = path.join(rootDir, 'env.json');
  const modeFile = path.join(rootDir, 'mode.txt');

  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(modeFile, 'ok', 'utf8');

  const pbcopyPath = path.join(binDir, 'pbcopy');
  const pbcopyScript = `#!/usr/bin/env node
const fs = require('node:fs');
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8').trim();
if (mode === 'fail') {
  process.stderr.write('pasteboard unavailable\\n');
  process.exit(1);
}
const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(clipFile)}, Buffer.concat(chunks));
  fs.writeFileSync(${JSON.stringify(envFile)}, JSON.stringify({
    LANG: process.env.LANG || null,
    LC_CTYPE: process.env.LC_CTYPE || null,
    LC_ALL: process.env.LC_ALL || null,
  }));
});
`;
  fs.writeFileSync(pbcopyPath, pbcopyScript, { mode: 0o755 });

  return {
    rootDir,
    binDir,
    dataDir,
    clipFile,
    envFile,
    modeFile,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  };
}

/**
 * 启动被测 MCP Server 子进程并提供 JSON-RPC 请求客户端。
 * @param {{binDir: string, dataDir: string}} fixture 夹具路径配置。
 * @returns {{request: (method: string, params?: Record<string, unknown>) => Promise<any>, close: () => Promise<void>}} 客户端实例。
 */
function startServerClient(fixture) {
  const child = spawn(process.execPath, [SERVER_ENTRY, `--data_dir=${fixture.dataDir}`], {
    env: {
      ...process.env,
      PATH: `${fixture.binDir}${path.delimiter}${process.env.PATH || ''}`,
      LC_ALL: 'C',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let nextId = 1;
  const pending = new Map();
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });

  rl.on('line', (line) => {
    if (!line.trim()) return;
    const msg = JSON.parse(line);
    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    if (msg.error) waiter.reject(new Error(msg.error.message));
    else waiter.resolve(msg.result);
  });

  return {
    request(method, params = {}) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`RPC timeout: ${method}`));
        }, RPC_TIMEOUT_MS);
        pending.set(id, {
          resolve: (res) => { clearTimeout(timer); resolve(res); },
          reject: (err) => { clearTimeout(timer); reject(err); },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    close() {
      return new Promise((resolve) => {
        rl.close();
        child.once('close', () => resolve());
        child.stdin.end();
        child.kill();
      });
    },
  };
}

/**
 * 极简 DOM 元素桩，支撑 MCP App 视图脚本的渲染、类名切换与点击事件分发。
 */
class FakeElement {
  /**
   * @param {string} tagName 标签名或 `#fragment`。
   * @param {string} [id=''] 元素 ID。
   */
  constructor(tagName, id = '') {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.textContent = '';
    this.title = '';
    this.type = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.scrollHeight = 180;
    this.scrollWidth = 480;
    this.scrollLeft = 0;
    this.offsetWidth = 320;
    this._classSet = new Set();
    this.style = {
      display: '',
      position: '',
      opacity: '',
      setProperty: () => {},
    };
    this.classList = {
      add: (...tokens) => tokens.forEach((t) => t && this._classSet.add(t)),
      remove: (...tokens) => tokens.forEach((t) => this._classSet.delete(t)),
      toggle: (token, force) => {
        const shouldHave = force === undefined ? !this._classSet.has(token) : Boolean(force);
        if (shouldHave) this._classSet.add(token);
        else this._classSet.delete(token);
        return shouldHave;
      },
      contains: (token) => this._classSet.has(token),
    };
  }

  get className() {
    return Array.from(this._classSet).join(' ');
  }

  set className(val) {
    this._classSet = new Set(String(val || '').split(/\s+/).filter(Boolean));
  }

  get innerHTML() {
    return this.textContent;
  }

  set innerHTML(val) {
    this.children = [];
    this.textContent = String(val || '');
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  appendChild(child) {
    if (child.tagName === '#FRAGMENT') {
      for (const item of child.children) {
        item.parentElement = this;
        this.children.push(item);
      }
      child.children = [];
      return child;
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
  }

  addEventListener(type, handler) {
    const list = this.listeners.get(type) || [];
    list.push(handler);
    this.listeners.set(type, list);
  }

  click() {
    const handlers = this.listeners.get('click') || [];
    const event = { stopPropagation() {}, preventDefault() {} };
    for (const fn of handlers) fn(event);
  }

  focus() {}

  select() {}

  closest(selector) {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    let cur = this;
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll() {
    return [];
  }
}

/**
 * 在隔离沙箱中加载 MCP App HTML 视图并与真实 MCP Server 建立 `postMessage` 桥接。
 * 沙箱默认模拟无 `clipboard-write` 权限的隔离 `iframe`。
 * @param {string} html `resources/read` 返回的完整 HTML 文本。
 * @param {{request: (method: string, params?: Record<string, unknown>) => Promise<any>}} client MCP 客户端。
 * @returns {{getElementById: (id: string) => FakeElement | null, findButtonsByText: (label: string) => FakeElement[], sendNotification: (method: string, params: Record<string, unknown>) => void, waitIdle: () => Promise<void>, dispose: () => void}} 视图沙箱控制器。
 */
function mountMcpAppView(html, client) {
  const byId = new Map();
  const body = new FakeElement('body');
  let match;
  ID_ELEMENT_RE.lastIndex = 0;
  while ((match = ID_ELEMENT_RE.exec(html)) !== null) {
    const el = new FakeElement(match[1], match[2]);
    byId.set(match[2], el);
    body.appendChild(el);
  }

  const winListeners = new Map();
  const activeTimers = new Set();
  const pendingRpc = [];

  const dispatchToView = (data) => {
    const handlers = winListeners.get('message') || [];
    for (const fn of handlers) fn({ data });
  };

  const windowObj = {
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    parent: {
      postMessage(payload) {
        if (!payload || typeof payload !== 'object') return;
        if (payload.method === 'ui/initialize') {
          const p = Promise.resolve().then(() => {
            dispatchToView({
              jsonrpc: '2.0',
              id: payload.id,
              result: { protocolVersion: '2026-01-26', hostContext: { theme: 'light' } },
            });
          });
          pendingRpc.push(p);
        } else if (payload.method === 'tools/call') {
          const p = client.request('tools/call', payload.params).then(
            (result) => dispatchToView({ jsonrpc: '2.0', id: payload.id, result }),
            (err) => dispatchToView({ jsonrpc: '2.0', id: payload.id, error: { code: -32603, message: err.message } }),
          );
          pendingRpc.push(p);
        }
      },
    },
  };

  const documentObj = {
    documentElement: new FakeElement('html'),
    body,
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#fragment'),
    execCommand: () => false,
  };

  const navigatorObj = {
    clipboard: {
      async writeText() {
        const err = new Error('The Clipboard API has been blocked because of a permissions policy');
        err.name = 'NotAllowedError';
        throw err;
      },
    },
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    navigator: navigatorObj,
    setTimeout(fn, ms) {
      // 跳过大于 200ms 的自动拉取或提示隐藏定时器，保持单测确定且零等待退出
      if (ms >= 200) return 0;
      const handle = setTimeout(() => {
        activeTimers.delete(handle);
        fn();
      }, ms);
      activeTimers.add(handle);
      return handle;
    },
    clearTimeout(handle) {
      if (handle) {
        activeTimers.delete(handle);
        clearTimeout(handle);
      }
    },
  };

  const scriptMatch = SCRIPT_TAG_RE.exec(html);
  assert.ok(scriptMatch, 'MCP App HTML 应包含可执行脚本');
  vm.runInNewContext(scriptMatch[1], sandbox);

  const collectButtons = (root, label, out = []) => {
    if (root.tagName === 'BUTTON' && root.textContent === label) out.push(root);
    for (const child of root.children) collectButtons(child, label, out);
    return out;
  };

  return {
    getElementById: (id) => byId.get(id) || null,
    findButtonsByText: (label) => collectButtons(body, label),
    sendNotification: (method, params) => dispatchToView({ jsonrpc: '2.0', method, params }),
    async waitIdle() {
      while (pendingRpc.length > 0) {
        const batch = pendingRpc.splice(0, pendingRpc.length);
        await Promise.all(batch);
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
    dispose() {
      for (const t of activeTimers) clearTimeout(t);
      activeTimers.clear();
    },
  };
}

test('copy_to_clipboard 工具声明为仅限前端调用，并以 UTF-8 写入含中文的路径', async () => {
  const fixture = createClipboardFixture();
  const client = startServerClient(fixture);

  try {
    await client.request('initialize', { protocolVersion: '2025-03-26' });
    const { tools } = await client.request('tools/list');
    const copyTool = tools.find((t) => t.name === 'copy_to_clipboard');

    assert.ok(copyTool, 'tools/list 应注册 copy_to_clipboard');
    assert.deepEqual(copyTool._meta?.ui?.visibility, ['app']);

    const targetPath = '/Users/demo/Projects/示例项目/产物目录/ChangeLog.md';
    const res = await client.request('tools/call', {
      name: 'copy_to_clipboard',
      arguments: { text: targetPath },
    });

    assert.equal(res.isError, undefined);
    assert.equal(res.structuredContent?.ok, true);
    assert.equal(fs.readFileSync(fixture.clipFile, 'utf8'), targetPath);

    const recordedEnv = JSON.parse(fs.readFileSync(fixture.envFile, 'utf8'));
    assert.equal(recordedEnv.LC_CTYPE, 'UTF-8');
    assert.equal(recordedEnv.LC_ALL, null);

    const emptyRes = await client.request('tools/call', {
      name: 'copy_to_clipboard',
      arguments: { text: '' },
    });
    assert.equal(emptyRes.isError, true);
  } finally {
    await client.close();
    fixture.cleanup();
  }
});

test('隔离 iframe 禁用浏览器剪贴板时，内嵌卡片与侧边栏点击“路径”均通过后端成功复制并正确报错', async () => {
  const fixture = createClipboardFixture();
  const client = startServerClient(fixture);

  try {
    await client.request('initialize', { protocolVersion: '2025-03-26' });

    const inlineRead = await client.request('resources/read', { uri: 'ui://finder-explorer/inline.html' });
    const inlineView = mountMcpAppView(inlineRead.contents[0].text, client);
    await inlineView.waitIdle();

    const inlinePath = '/Users/demo/Projects/示例项目/ChangeLog.md';
    inlineView.sendNotification('ui/notifications/tool-result', {
      structuredContent: {
        title: '产出文件列表',
        sourceDir: '/Users/demo/Projects/示例项目',
        items: [{
          name: 'ChangeLog.md',
          path: inlinePath,
          parentDir: '/Users/demo/Projects/示例项目',
          exists: true,
          isDirectory: false,
          size: 5836,
          ext: '.md',
        }],
      },
    });

    const inlineCopyBtns = inlineView.findButtonsByText('路径');
    assert.equal(inlineCopyBtns.length, 1);
    inlineCopyBtns[0].click();
    await inlineView.waitIdle();

    const statusBar = inlineView.getElementById('status-bar');
    assert.equal(fs.readFileSync(fixture.clipFile, 'utf8'), inlinePath);
    assert.equal(statusBar.textContent, '已复制文件路径');
    assert.equal(statusBar.classList.contains('error'), false);

    // 模拟系统剪贴板命令异常退出，断言前端准确提示错误
    fs.writeFileSync(fixture.modeFile, 'fail', 'utf8');
    inlineCopyBtns[0].click();
    await inlineView.waitIdle();
    assert.match(statusBar.textContent, /^复制失败：/);
    assert.equal(statusBar.classList.contains('error'), true);
    inlineView.dispose();

    // 验证侧边栏视图 app.html 的同类入口
    fs.writeFileSync(fixture.modeFile, 'ok', 'utf8');
    const appRead = await client.request('resources/read', { uri: 'ui://finder-explorer/app.html' });
    const appView = mountMcpAppView(appRead.contents[0].text, client);
    await appView.waitIdle();

    const appPath = '/Users/demo/Projects/示例项目/config/install-policy.conf';
    appView.sendNotification('ui/notifications/tool-result', {
      structuredContent: {
        mode: 'directory',
        roots: [],
        listing: {
          currentPath: '/Users/demo/Projects/示例项目/config',
          parentPath: '/Users/demo/Projects/示例项目',
          breadcrumbs: [{ name: 'config', path: '/Users/demo/Projects/示例项目/config' }],
          entries: [{
            name: 'install-policy.conf',
            path: appPath,
            isDirectory: false,
            isSymlink: false,
            size: 6656,
            mtimeMs: Date.now(),
            ext: '.conf',
          }],
          totalCount: 1,
          truncated: false,
        },
      },
    });

    const appCopyBtns = appView.findButtonsByText('路径');
    assert.equal(appCopyBtns.length, 1);
    appCopyBtns[0].click();
    await appView.waitIdle();

    const toast = appView.getElementById('toast');
    assert.equal(fs.readFileSync(fixture.clipFile, 'utf8'), appPath);
    assert.equal(toast.textContent, '已复制文件路径');
    assert.equal(toast.classList.contains('error'), false);
    appView.dispose();
  } finally {
    await client.close();
    fixture.cleanup();
  }
});
