import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// With zero children the shell selects the full PIDL in its parent folder.
const selectItem = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FinderShell {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int SHParseDisplayName(string name, IntPtr context, out IntPtr pidl, uint mask, IntPtr attrs);
    [DllImport("shell32.dll", ExactSpelling = true)]
    static extern int SHOpenFolderAndSelectItems(IntPtr pidl, uint count, IntPtr children, uint flags);
    public static void Select(string name) {
        IntPtr pidl;
        Marshal.ThrowExceptionForHR(SHParseDisplayName(name, IntPtr.Zero, out pidl, 0, IntPtr.Zero));
        try {
            Marshal.ThrowExceptionForHR(SHOpenFolderAndSelectItems(pidl, 0, IntPtr.Zero, 0));
        } finally {
            Marshal.FreeCoTaskMem(pidl);
        }
    }
}
'@
[FinderShell]::Select($env:FINDER_TARGET_PATH)
`;

export function buildCommand(action, targetPath, isDirectory, platform = process.platform) {
  const reveal = action === 'reveal';
  if (platform === 'darwin') {
    return { file: 'open', args: reveal ? ['-R', targetPath] : [targetPath] };
  }
  if (platform !== 'win32') {
    return { file: 'xdg-open', args: [reveal && !isDirectory ? path.posix.dirname(targetPath) : targetPath] };
  }

  const winPath = path.win32.resolve(targetPath);
  const isRoot = path.win32.parse(winPath).root.toLowerCase() === winPath.toLowerCase();
  const openFolder = isRoot || (!reveal && isDirectory);
  if (openFolder || (reveal && !winPath.includes(','))) {
    return {
      file: 'explorer.exe',
      args: [openFolder ? `"${winPath}"` : `/select,"${winPath}"`],
      options: { detached: true, stdio: 'ignore', windowsVerbatimArguments: true },
    };
  }

  const script = reveal ? selectItem : 'Start-Process -FilePath $env:FINDER_TARGET_PATH';
  return {
    file: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
    options: { env: { ...process.env, FINDER_TARGET_PATH: winPath }, windowsHide: true },
  };
}

async function run({ file, args, options }) {
  if (file !== 'explorer.exe') {
    await execFileAsync(file, args, options);
    return;
  }
  // Explorer may exit with code 1 after handing off to the desktop shell.
  await new Promise((resolve, reject) => {
    const child = spawn(file, args, options);
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

export function revealInFileManager(targetPath, isDirectory) {
  return run(buildCommand('reveal', targetPath, isDirectory));
}

export function openInDefaultApp(targetPath, isDirectory) {
  return run(buildCommand('open', targetPath, isDirectory));
}
