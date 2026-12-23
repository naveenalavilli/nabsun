import path from 'node:path';
import { app } from 'electron';

type ProtocolHandler = (url: string) => Promise<{ path: string }>;

/** Compare the executable Windows will actually launch for both web protocols. */
export async function isWindowsDefaultBrowser(
  getHandler: ProtocolHandler = url => app.getApplicationInfoForProtocol(url),
  executable = process.execPath,
): Promise<boolean> {
  const expected = path.win32.normalize(executable).toLowerCase();
  try {
    const handlers = await Promise.all([getHandler('http://example.test/'), getHandler('https://example.test/')]);
    return handlers.every(handler => path.win32.normalize(handler.path).toLowerCase() === expected);
  } catch {
    return false;
  }
}
