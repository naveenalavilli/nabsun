/** Keep app-written explanations and hide transport wrappers and system errors. */
export function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const message = error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').trim();
  return !message || /(?:\b(?:ENOENT|EACCES|EPERM|EPIPE|ENOSPC|ECONN\w+|ETIMEDOUT)\b|net::ERR_|[A-Z]:\\|\b(?:TypeError|SyntaxError|Error invoking remote method):)/i.test(message)
    ? fallback : message;
}

/** Recognize current provider errors and the versions saved in older chats. */
export function assistantRecoveryMessage(text: string, kind: 'muted' | 'error'): string | undefined {
  if (text.startsWith('The selected model is not installed on the Ollama server.') ||
      /^Ollama request failed \(404\).*model.*not found/is.test(text)) {
    return 'The selected model isn’t installed on your Ollama server. Choose a model that’s available there, or switch assistants.';
  }
  const account = /^(?:Codex \(CLI\)|Codex:)/.test(text) ? 'ChatGPT'
    : /^(?:Claude Code \(CLI\)|Claude Code:)/.test(text) ? 'Claude'
    : text.startsWith('GitHub Copilot:') ? 'GitHub Copilot' : undefined;
  if (account && /not logged in|not authenticated|please (?:log|sign) in|please run \/login|authentication required/i.test(text)) {
    return `Sign in to your ${account} account again to keep using it. You can also choose another assistant.`;
  }
  if (kind !== 'error') return;
  if (/does not support (?:image|vision)|image input is not supported|unsupported (?:image input|modality)|could not confirm image support/i.test(text)) {
    return 'This assistant couldn’t read the image. Choose a model that supports images in Assistant choice, then try again.';
  }
  if (/^(?:401|403)\b/.test(text)) return 'The AI service didn’t accept this connection. Check your account or API key in Assistant choice.';
  if (/^404\b/.test(text)) return 'The AI service couldn’t find that model. Choose an available model in Assistant choice.';
  if (/^429\b/.test(text)) return 'The AI service has reached a usage limit. Try again later or choose another assistant.';
  if (/^5\d\d\b/.test(text)) return 'The AI service is temporarily unavailable. Try again in a moment.';
  if (/^(?:Ollama request failed|Ollama could not answer|(?:Codex|Claude Code) \(CLI\) exited|The local model did not start|Could not start the local model engine)/.test(text) ||
      /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|connection error|failed to fetch/i.test(text)) {
    return 'The assistant couldn’t respond. Try again, or check the connection and model in Assistant choice.';
  }
}
