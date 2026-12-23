import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const runFile = promisify(execFile);
const userChoices = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations';

export function isNabsunProgId(output: string): boolean {
  return /^\s*ProgId[ \t]+REG_SZ[ \t]+Nabsun\.Url[ \t]*\r?$/im.test(output);
}

/** Read the effective per-user choice without modifying protected OS settings. */
export async function isWindowsDefaultBrowser(): Promise<boolean> {
  const registry = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  const choices = await Promise.all(['http', 'https'].map(async scheme => {
    try {
      const { stdout } = await runFile(registry, ['query', `${userChoices}\\${scheme}\\UserChoice`, '/v', 'ProgId'], {
        encoding: 'utf8', windowsHide: true, timeout: 3000, maxBuffer: 8192,
      });
      return isNabsunProgId(stdout);
    } catch {
      return false;
    }
  }));
  return choices.every(Boolean);
}
