import type { AgentExtension, ProviderId, Settings } from '../../shared/types';
import type { Provider } from '../ai/provider';
import type { SecretStore } from '../store';

/**
 * The catalogue behind the Assistants panel.
 *
 * Codex and Claude Code are separate programs you connect and sign into once,
 * after which the browser drives them. Choosing one here makes it the active
 * assistant backend; Nabsun hands it page tools over MCP and never sees its
 * account credentials.
 */
const CATALOG: Omit<AgentExtension, 'installed' | 'active' | 'detail'>[] = [
  {
    id: 'copilot-cli',
    name: 'GitHub Copilot',
    publisher: 'GitHub',
    kind: 'cli',
    summary: 'Use the GitHub account you already use for Copilot.',
    capabilities: ['Sign in with GitHub', 'Use browser tools with Nabsun approvals'],
  },
  {
    id: 'codex-cli',
    name: 'Codex',
    publisher: 'OpenAI',
    kind: 'cli',
    summary:
      'Use your existing ChatGPT login. Nabsun connects through Codex.',
    capabilities: [
      'Sign in with your ChatGPT account',
      'Read pages, click, type, and extract information',
      'Browser actions follow your approval settings',
    ],
    docsUrl: 'https://developers.openai.com/codex/cli',
  },
  {
    id: 'claude-cli',
    name: 'Claude Code',
    publisher: 'Anthropic',
    kind: 'cli',
    summary:
      'Use your existing Claude login. Nabsun connects through Claude Code.',
    capabilities: [
      'Sign in with your Claude account',
      'Read pages, click, type, and extract information',
      'Browser actions follow your approval settings',
    ],
    docsUrl: 'https://code.claude.com/docs',
  },
  {
    id: 'anthropic',
    name: 'Claude API',
    publisher: 'Anthropic',
    kind: 'api',
    summary:
      'Talks to the Claude API directly with a key you provide. The browser runs the agent loop itself.',
    capabilities: [
      'Claude Opus 5 and the rest of the Claude family',
      'Streaming, adaptive thinking, prompt caching',
      'Key encrypted with the OS keychain',
    ],
    docsUrl: 'https://console.anthropic.com',
  },
  {
    id: 'openai',
    name: 'OpenAI API',
    publisher: 'OpenAI',
    kind: 'api',
    summary:
      'Talks to the OpenAI API (or any OpenAI-compatible endpoint) with a key you provide.',
    capabilities: [
      'GPT-5.1 and other chat-completions models',
      'Works against any OpenAI-compatible base URL',
      'Key encrypted with the OS keychain',
    ],
    docsUrl: 'https://platform.openai.com',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    publisher: 'Ollama',
    kind: 'local',
    summary: 'Runs a model locally through Ollama. Nothing leaves the machine, and no key is needed.',
    capabilities: ['Local models, no account', 'Tool calling on models that support it'],
    installCommand: 'Download from https://ollama.com, then: ollama pull llama3.1',
    docsUrl: 'https://ollama.com',
  },
];

export async function listAgentExtensions(
  settings: Settings,
  providers: Map<ProviderId, Provider>,
  secrets: SecretStore,
): Promise<AgentExtension[]> {
  return Promise.all(CATALOG.map(async (entry) => {
    const provider = providers.get(entry.id);
    let installed = false;
    let detail: string | undefined;

    if (entry.id === 'copilot-cli') {
      installed = Boolean(provider);
    } else if (entry.kind === 'cli') {
      // "Installed" means the binary is actually on this machine.
      const binary = provider?.binaryPath ?? null;
      installed = Boolean(binary);
      detail = binary ? 'Ready on this device' : 'Set up automatically when you connect';
    } else if (entry.kind === 'local') {
      installed = true;
      detail = settings.baseUrls.ollama;
    } else {
      installed = secrets.has(entry.id);
      detail = installed ? 'API key stored' : 'No API key yet';
    }

    return {
      ...entry,
      installed,
      active: settings.provider === entry.id,
      detail,
    };
  }));
}

