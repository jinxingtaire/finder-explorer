import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { buildCommand } from '../server/system.mjs';

const win = process.platform === 'win32';
const server = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-test-'));
const folder = path.join(home, '中文 Project');
const file = path.join(folder, '文件 & % ^.docx');
const scratch = path.join(home, 'scratch');
const conv = path.join(home, 'brain', 'test');
const noise = ['Desktop.INI', 'Thumbs.db', '$Recycle.Bin', 'System Volume Information',
  'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'DumpStack.log.tmp'];

function verifyCommands() {
  const config = JSON.parse(fs.readFileSync(new URL('../mcp_config.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.mcpServers.finder, {
    command: 'node', args: ['${PLUGIN_ROOT}/server/index.mjs', '--data_dir=${PLUGIN_DATA}'],
  });
  const plugin = JSON.parse(fs.readFileSync(new URL('../plugin.json', import.meta.url), 'utf8'));
  assert.equal(plugin.name, 'finder-explorer');
  assert.equal(plugin.version, '1.2.0');
  const target = "C:/中文 a & % ^ ' $/note.txt";
  const resolved = path.win32.resolve(target);
  const options = { detached: true, stdio: 'ignore', windowsVerbatimArguments: true };
  for (const dir of [true, false]) {
    assert.deepEqual(buildCommand('reveal', target, dir, 'win32'), {
      file: 'explorer.exe', args: ['/select,"' + resolved + '"'], options,
    });
  }
  assert.deepEqual(buildCommand('reveal', 'C:/', true, 'win32').args, ['"C:\\"']);
  assert.deepEqual(buildCommand('reveal', '//server/share/中文.txt', false, 'win32').args,
    ['/select,"\\\\server\\share\\中文.txt"']);
  assert.deepEqual(buildCommand('open', target, true, 'win32'), {
    file: 'explorer.exe', args: ['"' + resolved + '"'], options,
  });
  for (const action of ['open', 'reveal']) {
    const p = resolved + ',1';
    const cmd = buildCommand(action, p, false, 'win32');
    assert.equal(cmd.file, 'powershell.exe');
    assert.equal(cmd.options.windowsHide, true);
    assert.equal(cmd.options.env.FINDER_TARGET_PATH, p);
    assert.deepEqual(cmd.args.slice(0, -1), ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command']);
    const script = cmd.args.at(-1);
    assert.ok(!script.includes(p));
    assert.match(script, /\$env:FINDER_TARGET_PATH/);
    if (action === 'reveal') {
      assert.match(script, /SHParseDisplayName/);
      assert.match(script, /SHOpenFolderAndSelectItems/);
    } else assert.equal(script, 'Start-Process -FilePath $env:FINDER_TARGET_PATH');
  }
  assert.deepEqual(buildCommand('reveal', '/a/b', false, 'darwin'), { file: 'open', args: ['-R', '/a/b'] });
  assert.deepEqual(buildCommand('open', '/a/b', false, 'darwin'), { file: 'open', args: ['/a/b'] });
  assert.deepEqual(buildCommand('reveal', '/a/b', false, 'linux'), { file: 'xdg-open', args: ['/a'] });
  assert.deepEqual(buildCommand('reveal', '/a/b', true, 'linux').args, ['/a/b']);
  assert.deepEqual(buildCommand('open', '/a/b', false, 'linux').args, ['/a/b']);
  console.log('PASS system command arguments (Windows, macOS, Linux)');
}

async function verifyHtml(html) {
  assert.ok(html.length > 1000);
  assert.doesNotMatch(html, /\.split\(['"]\/['"]\)|<script[^>]+src=/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);
  for (const [, source] of scripts) new vm.Script(source);
  const js = scripts[0][1];
  const helpers = js.match(/      (?:async )?function (?:samePath|getBaseName|copyText|copyPath|getIcon)\([^]*?\n      }/g);
  const state = { platform: 'win32' };
  let message, removed, selected, allow = true;
  const show = text => { message = text; };
  const context = {
    state, showToast: show, showStatus: show,
    navigator: { clipboard: { async writeText() { throw Error('denied'); } } },
    document: {
      createElement: () => ({ style: {}, select() { selected = this.value; }, remove() { removed = true; } }),
      body: { appendChild() {} },
      execCommand: command => command === 'copy' && allow,
    },
  };
  vm.runInNewContext(helpers.join('\n'), context);
  assert.equal(context.getBaseName('C:\\a\\中文.txt'), '中文.txt');
  assert.ok(context.samePath('C:\\A\\', 'c:/a'));
  state.platform = 'darwin';
  assert.ok(!context.samePath('/A', '/a'));
  for (const ext of '.bat .ps1 .cmd .docx .xlsx .pptx .zip .7z .rar .exe .msi'.split(' ')) {
    assert.notEqual(context.getIcon({ ext }), context.getIcon({ ext: '.unknown' }));
  }
  const copy = context.copyText || context.copyPath;
  await copy(file);
  assert.ok(removed && selected === file);
  assert.match(message, /已复制/);
  allow = false;
  await copy(file);
  assert.match(message, /复制失败/);
}

async function verifyServer() {
  for (const dir of [folder, scratch, conv, path.join(home, 'OneDrive', 'Desktop'), path.join(home, 'Documents')]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  for (const p of [file, path.join(conv, '报告.md'), ...['.dot', ...noise].map(n => path.join(folder, n))]) {
    fs.writeFileSync(p, 'test');
  }
  const requests = [];
  const rpc = (method, params = {}) => requests.push({ jsonrpc: '2.0', id: requests.length + 1, method, params });
  const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  const uris = ['ui://finder-explorer/app.html', 'ui://finder-explorer/inline.html'];
  rpc('initialize');
  rpc('tools/list');
  rpc('resources/list');
  for (const uri of uris) rpc('resources/read', { uri });
  call('show_files_inline', { paths: [pathToFileURL(file).href, ' "' + file + '" ', "'" + file + "'"] });
  call('open_finder_browser', { path: file });
  const paths = [pathToFileURL(folder).href, '"' + folder + '"', '~', '~\\', '~/中文 Project', '~\\中文 Project'];
  if (win) paths.push('C:', 'c:', 'C:\\');
  for (const p of paths) call('list_directory', { path: p });
  call('list_directory', { path: folder, showHidden: true });
  call('get_recent_artifacts');
  const alias = win ? folder.toUpperCase() : folder;
  for (const args of [{ pinPath: folder }, { pinPath: alias }, { unpinPath: alias }]) call('update_browser_prefs', args);
  for (const name of ['reveal_in_finder', 'open_in_system', 'list_directory']) {
    call(name, { path: path.join(home, 'missing') });
  }

  const env = { ...process.env, HOME: home, USERPROFILE: home, ANTIGRAVITY_APP_DATA_DIR: home };
  delete env.FINDER_EXPLORER_APP_HTML;
  delete env.FINDER_EXPLORER_INLINE_HTML;
  // File-backed stdio avoids named pipes on restricted Windows hosts.
  const input = path.join(home, 'requests.jsonl');
  const output = path.join(home, 'responses.jsonl');
  fs.writeFileSync(input, requests.map(r => JSON.stringify(r)).join('\n') + '\n');
  const stdin = fs.openSync(input, 'r');
  const stdout = fs.openSync(output, 'w');
  try {
    const child = spawnSync(process.execPath, [server, '--data_dir=' + path.join(home, 'prefs')], {
      cwd: home, env, stdio: [stdin, stdout, 'inherit'], timeout: 60000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0);
  } finally {
    fs.closeSync(stdin);
    fs.closeSync(stdout);
  }
  const results = new Map(fs.readFileSync(output, 'utf8').trim().split(/\r?\n/).map(line => {
    const msg = JSON.parse(line);
    assert.equal(msg.error, undefined);
    return [msg.id, msg.result];
  }));
  assert.equal(results.size, requests.length);
  let id = 0;
  const next = () => results.get(++id);
  assert.equal(next().serverInfo.version, '1.2.0');
  assert.deepEqual(next().tools.map(t => t.name).sort(), ['open_finder_browser', 'show_files_inline',
    'list_directory', 'get_recent_artifacts', 'reveal_in_finder', 'open_in_system', 'update_browser_prefs'].sort());
  assert.deepEqual(next().resources.map(r => r.uri), uris);
  for (const uri of uris) {
    const [resource] = next().contents;
    assert.equal(resource.uri, uri);
    await verifyHtml(resource.text);
    console.log('PASS syntax, paths, icons and clipboard fallback', uri);
  }
  const data = () => {
    const result = next();
    assert.ok(!result.isError, result.content[0].text);
    const sc = result.structuredContent;
    assert.equal(sc.platform, process.platform);
    assert.equal(sc.pathSep, path.sep);
    assert.equal(sc.fileManagerName, win ? '资源管理器' : process.platform === 'darwin' ? '访达' : '文件管理器');
    assert.equal(sc.revealCommandHint, win ? 'explorer /select' : process.platform === 'darwin' ? 'open -R' : 'xdg-open');
    return sc;
  };
  assert.deepEqual(data().items.map(i => i.path), [file, file, file]);
  const browser = data();
  assert.equal(browser.highlightPath, file);
  assert.ok(browser.roots.some(r => r.path === scratch && r.badge === '项目'));
  if (win) {
    assert.ok(browser.roots.some(r => r.category === 'drive' && r.path === 'C:\\'));
    assert.ok(browser.roots.some(r => r.path === path.join(home, 'OneDrive', 'Desktop')));
  }
  assert.equal(browser.listing.totalCount, win ? 1 : 1 + noise.length);
  for (const p of paths) {
    const { listing } = data();
    if (p[1] === ':') {
      assert.equal(listing.breadcrumbs.length, 1);
      assert.equal(listing.breadcrumbs[0].name.toUpperCase(), 'C:\\');
    } else assert.equal(listing.currentPath, ['~', '~\\'].includes(p) ? home : folder);
  }
  assert.equal(data().listing.totalCount, 2 + noise.length);
  assert.equal(data().artifacts.items[0].name, '报告.md');
  for (const expected of [[folder], [folder], []]) assert.deepEqual(data().prefs.pinnedPaths, expected);
  for (let i = 0; i < 3; ++i) assert.equal(next().isError, true);
  assert.equal(id, requests.length);
  console.log('PASS', id, 'stdio JSON-RPC requests on', process.platform);
}

try {
  verifyCommands();
  await verifyServer();
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
