import type { ProviderId, Settings } from './types';

export const ASSISTANT_ACCOUNT_NAMES: Partial<Record<ProviderId, string>> = {
  'codex-cli': 'ChatGPT',
  'claude-cli': 'Claude',
  'copilot-cli': 'GitHub Copilot',
};

export function assistantSelection(settings: Pick<Settings, 'provider' | 'models'>, localModelName?: string, translate = (text: string) => text): string {
  const provider = settings.provider;
  const names = { local: translate('Local AI'), openai: 'OpenAI-compatible API', anthropic: 'Claude API', ollama: 'Ollama' };
  const name = ASSISTANT_ACCOUNT_NAMES[provider] ?? names[provider as keyof typeof names] ?? provider;
  if (provider === 'local') return localModelName ? `${name} · ${localModelName}` : name;
  const model = settings.models?.[provider]?.trim();
  return `${name} · ${model || translate(provider === 'copilot-cli' ? 'Copilot chooses the model' : 'Default model')}`;
}

export type AssistantApprovalMode = 'ask' | 'automatic' | 'full';
export const APPROVAL_MODES = {
  ask: { label: 'Ask for approval', chip: 'Ask me before acting', description: 'The assistant can read pages. It asks before taking actions like clicking, typing, or changing files.' },
  automatic: { label: 'Approve routine actions', chip: 'Allow routine actions', description: 'Let the assistant click and type on the first site in a task. It still asks before uploads, scripts, file changes, or actions on other sites.' },
  full: { label: 'Full access', chip: 'Act without asking', description: 'Let the assistant act without asking. Nabsun’s file tools can only use folders you share.' },
} as const;

export function approvalMode(settings: Pick<Settings, 'autoApprove' | 'approvalMode'>): AssistantApprovalMode {
  if (settings.approvalMode === 'full' && settings.autoApprove.dangerous === true) return 'full';
  return settings.autoApprove.write ? 'automatic' : 'ask';
}

export function approvalSettings(mode: AssistantApprovalMode): Partial<Settings> {
  return { approvalMode: mode, autoApprove: { safe: true, write: mode !== 'ask', dangerous: mode === 'full' } };
}

export const USAGE_AGREEMENT_VERSION = 1;
export function needsUsageAgreement(settings: Pick<Settings, 'usageAgreementRequired' | 'usageAgreementVersion'>): boolean {
  return settings.usageAgreementRequired === true && settings.usageAgreementVersion !== USAGE_AGREEMENT_VERSION;
}

/**
 * Existing profiles keep their settings, but see each materially new setup
 * choice once. This is deliberately separate from `onboardingCompleted`: an
 * upgrade must not turn an established profile back into a new one.
 */
export const SETUP_CONFIRMATION_VERSION = 1;
export function needsSetupConfirmation(
  settings: Pick<Settings, 'onboardingCompleted' | 'setupConfirmationVersion'>,
): boolean {
  return settings.onboardingCompleted === true
    && settings.setupConfirmationVersion !== SETUP_CONFIRMATION_VERSION;
}

export function needsSetupPrompt(
  settings: Pick<Settings, 'onboardingCompleted' | 'setupConfirmationVersion' | 'usageAgreementRequired' | 'usageAgreementVersion'>,
): boolean {
  return !settings.onboardingCompleted || needsSetupConfirmation(settings);
}
