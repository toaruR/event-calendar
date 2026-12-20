import { spawn } from 'node:child_process';

/** Open a local file with the OS default application (no shell; the path is never interpreted). */
export function openWithDefaultApp(path: string): void {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [path]]
    : process.platform === 'darwin' ? ['open', [path]]
    : ['xdg-open', [path]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => { /* best effort: the GUI already got 200 */ });
  child.unref();
}
