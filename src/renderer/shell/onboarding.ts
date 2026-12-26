import { isImeKey } from './keyboard';
import { languagePicker, t, translateUI } from './i18n';
import type { ProviderId, Settings } from '../../shared/types';
import {
  ASSISTANT_ACCOUNT_NAMES,
  needsSetupConfirmation,
  needsUsageAgreement,
  SETUP_CONFIRMATION_VERSION,
  USAGE_AGREEMENT_VERSION,
} from '../../shared/assistantSettings';
import { LOCAL_MODEL, localModelSize, type LocalModelStatus } from '../../shared/localModel';
import { localModelPicker } from './localModelPicker';

const examples = [
  { label: 'Fill a form', prompt: 'Fill this form using the details I provide. Ask me for anything missing and let me review it before submitting.', steps: ['Find the right fields', 'Enter the details you provide', 'Leave the form ready for your review'], note: 'Open the form first. Add your details to the draft before sending.' },
  { label: 'Compare options', prompt: 'Find three options on this website that match my needs. Open them in separate tabs and compare the main differences. Ask me for my requirements first.', steps: ['Ask what matters to you', 'Search and open matching options', 'Compare them so you can decide'], note: 'Open a store or listings website. A more capable assistant works best for multi-step tasks.' },
  { label: 'Find a page', prompt: 'Find the returns policy on this website and open it for me.', steps: ['Look for the help or support area', 'Follow the relevant links', 'Bring the policy page into view'], note: 'Open a store website first. Navigation may ask for your approval.' },
  { label: 'Understand a page', prompt: 'Explain this page in three short points, then suggest a useful next step.', steps: ['Read the page you include', 'Pick out the important details', 'Suggest what to do next'], note: 'A good first task for Local AI. Keep Use this page checked.' },
] as const;
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));
const panelIcon = '<svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="2"/><path d="M11.5 3v14M14.5 7v6"/></svg>';

export class OnboardingView {
  private selectedExample = 0;
  private step = 0;
  private modelStatus: LocalModelStatus | null = null;
  private modelRevision = 0;
  private modelCheckFailed = false;
  private modelDownloadError = '';
  private completing = false;
  private modelPicker = localModelPicker(next => {
    if (next.modelId === this.modelStatus?.modelId) return;
    this.modelStatus = next;
    this.modelDownloadError = '';
    this.renderModelOffer();
  }, true);
  private reconfirming = false;

  constructor(
    private root: HTMLElement,
    private finish: (next: Settings, destination: 'chat' | 'settings' | 'company-ai' | 'browse' | 'resume', prompt?: string, account?: ProviderId) => void,
  ) {
    window.nabsun.localModel.onStatus(status => {
      this.modelRevision++;
      const sameDownload = this.modelStatus?.state === 'downloading' && status.state === 'downloading' &&
        this.modelStatus.modelId === status.modelId;
      const finishedDownload = (this.modelStatus?.state === 'downloading' || this.modelStatus?.state === 'verifying') &&
        status.state === 'ready' && (status.source === 'managed' || status.hasManagedDownload);
      this.modelStatus = status;
      this.modelCheckFailed = false;
      this.modelDownloadError = '';
      if (sameDownload && this.updateDownloadProgress(status)) return;
      this.renderModelOffer();
      const announcement = this.root.querySelector('[data-local-model-announcement]');
      if (announcement && (finishedDownload || status.state === 'downloading')) {
        announcement.textContent = finishedDownload ? t('Local AI download is ready.') : '';
      }
    });
    void this.checkModel();
  }

  private async checkModel() {
    const revision = ++this.modelRevision;
    this.modelCheckFailed = false;
    this.renderModelOffer();
    try {
      const status = await window.nabsun.localModel.status();
      if (revision !== this.modelRevision) return;
      this.modelStatus = status;
    } catch {
      if (revision !== this.modelRevision) return;
      this.modelCheckFailed = true;
    }
    this.renderModelOffer();
  }

  private addLanguagePicker(settings?: Settings) {
    const picker = languagePicker(settings?.interfaceLanguage ?? 'en', () => {
      translateUI(this.root);
      this.renderModelOffer();
    });
    this.root.prepend(picker);
    translateUI(this.root);
  }

  render(settings?: Settings) {
    if (settings && needsUsageAgreement(settings)) { this.renderAgreement(settings); return; }
    this.reconfirming = Boolean(settings && needsSetupConfirmation(settings));
    if (settings && this.reconfirming) { this.renderConfirmation(settings); return; }
    this.selectedExample = 0;
    this.step = 0;
    this.root.innerHTML = `
      <div class="guide-heading"><span class="welcome-eyebrow">WELCOME TO NABSUN</span></div>
      <h1>Choose your assistant</h1>
      <p class="welcome-intro">Use an account you already have, run AI on this computer, or browse and set it up later.</p>
      <div id="local-model-offer" class="local-model-offer"></div>
      <p class="local-model-announcement" role="status" data-local-model-announcement></p>
      <details class="guide-tour">
      <summary><span class="guide-tour-label">See how Nabsun works</span><span class="guide-tour-meta">Optional &middot; 3 short steps</span></summary>
      <div class="guide-tour-body">
      <div class="guide-tabs" role="tablist" aria-label="Getting started sections">
        <button id="guide-tab-0" role="tab" aria-controls="guide-panel-0" aria-selected="true" tabindex="0" data-guide-step="0"><span>1</span> Find your way</button>
        <button id="guide-tab-1" role="tab" aria-controls="guide-panel-1" aria-selected="false" tabindex="-1" data-guide-step="1"><span>2</span> Try a task</button>
        <button id="guide-tab-2" role="tab" aria-controls="guide-panel-2" aria-selected="false" tabindex="-1" data-guide-step="2"><span>3</span> Stay in control</button>
      </div>
      <section class="guide-panel" id="guide-panel-0" role="tabpanel" aria-labelledby="guide-tab-0" tabindex="0">
        <div class="guide-panel-heading"><h2>One place to browse and get things done</h2><p>Start on the website where you want to work. Use the Assistant button in the toolbar to show or hide the panel.</p></div>
        <div class="welcome-illustration guide-map" role="img" aria-label="Illustration of the browser toolbar: address bar for opening a website and panel button on the right for the assistant. The webpage is beside an assistant with a message box and Send button.">
          <div class="guide-browserbar"><span aria-hidden="true">&larr; &nbsp; &rarr;</span><span class="guide-address">Search or enter address</span><span class="guide-panel-button">${panelIcon}</span></div>
          <div class="guide-page"><span class="tour-tag">YOUR WEBSITE</span><strong>The place you want to work</strong><div class="guide-field"></div><div class="guide-field short"></div><span class="guide-map-caption">Browse, sign in, and open your page as usual.</span></div>
          <div class="guide-assistant"><strong>Assistant</strong><span class="guide-bubble">Tell me what you want done.</span><span class="guide-map-caption">Use this page &middot; Ask me before acting</span><div class="guide-message">Your request <b>Send</b></div></div>
        </div>
        <div class="guide-tip-grid"><article><h3>Use this page</h3><p>Includes text from the open page with your message. Turn it off for a question that does not need that context.</p></article><article><h3>Make room for your work</h3><p>Drag the assistant divider to resize it. Its options menu has Detach assistant and Text size.</p></article></div>
      </section>
      <section class="guide-panel" id="guide-panel-1" role="tabpanel" aria-labelledby="guide-tab-1" tabindex="0" hidden>
        <div class="guide-panel-heading"><h2>Describe the outcome, not every click</h2><p>Pick an example to see how a task works. These are illustrations, not live actions.</p></div>
        <div class="guide-examples" role="group" aria-label="Example tasks">${examples.map((example, index) => `<button data-guide-example="${index}" aria-pressed="${index === 0}">${example.label}</button>`).join('')}</div>
        <div class="guide-task"><div><span class="tour-tag">YOUR REQUEST</span><blockquote id="guide-prompt"></blockquote><p class="hint" id="guide-example-note"></p></div><div><span class="tour-tag">WHAT NABSUN CAN DO</span><ol id="guide-task-steps"></ol><p class="guide-review">You review the result. Nothing in this tour is submitted.</p></div></div>
        ${settings?.onboardingCompleted
          ? '<button class="primary" data-action="example">Open this example as a draft</button><p class="hint">Edit the message and press Send when ready.</p>'
          : '<button class="primary" data-guide-setup>Back to setup</button><p class="hint">Choose an assistant before trying an example.</p>'}
      </section>
      <section class="guide-panel" id="guide-panel-2" role="tabpanel" aria-labelledby="guide-tab-2" tabindex="0" hidden>
        <div class="guide-panel-heading"><h2>You decide what happens next</h2><p>Give it a task, follow its progress, and check the result before making changes that matter.</p></div>
        <div class="guide-control-grid">
          <article><span class="guide-control-symbol" aria-hidden="true">&#10003;</span><h3>Review requested actions</h3><p>Reading is allowed by default. Clicks, typing, and navigation ask for approval unless you have allowed them. Check the request before approving.</p></article>
          <article><span class="guide-control-symbol" aria-hidden="true">&#9632;</span><h3>Stop or change direction</h3><p>Press Stop to cancel the running task and clear queued follow-ups. Cancellation cannot undo an action already completed on a website.</p></article>
          <article><span class="guide-control-symbol" aria-hidden="true">&#8644;</span><h3>Line up your next request</h3><p>While the assistant works, use Send next to queue a follow-up. Remove a pending prompt with its cancel button before it starts.</p></article>
        </div>
        <div class="guide-permission-note"><strong>Start with Ask for approval while you learn.</strong><p>Choose your approval mode in Settings. Approve routine actions reduces prompts on one site; Full access can run powerful tools without asking. Folder access still needs your permission.</p></div>
        <p class="hint">The local model runs on your computer. Websites still use the internet. An online assistant receives the messages and context you send to it.</p>
      </section>
      <div class="guide-navigation"><button data-guide-back hidden>Back</button><span class="guide-progress" aria-live="polite">Section 1 of 3</span><button data-guide-next>Next: Try a task &rarr;</button></div>
      <p class="guide-return hint">Reopen this guide from the assistant or Settings &rarr; Getting started. Change assistants in Settings &rarr; Assistant choice.</p>
      </div>
      </details>
      <p class="welcome-status" role="status"></p>`;
    this.addLanguagePicker(settings);
    this.updateExample();
    this.renderModelOffer();
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-action]')) {
      if (button.closest('#local-model-offer')) continue;
      button.addEventListener('click', () => void this.complete(button.dataset.action!));
    }
    for (const button of this.root.querySelectorAll<HTMLButtonElement>('[data-guide-example]')) {
      button.addEventListener('click', () => { this.selectedExample = Number(button.dataset.guideExample); this.updateExample(); });
    }
    for (const tab of this.root.querySelectorAll<HTMLButtonElement>('[data-guide-step]')) {
      tab.addEventListener('click', () => this.showStep(Number(tab.dataset.guideStep)));
      tab.addEventListener('keydown', event => {
        if (isImeKey(event)) return;
        const index = Number(tab.dataset.guideStep);
        const rtl = document.documentElement.lang === 'ar';
        const next = event.key === 'ArrowRight' ? (index + (rtl ? 2 : 1)) % 3 : event.key === 'ArrowLeft' ? (index + (rtl ? 1 : 2)) % 3 : event.key === 'Home' ? 0 : event.key === 'End' ? 2 : null;
        if (next === null) return;
        event.preventDefault(); this.showStep(next, true);
      });
    }
    const tour = this.root.querySelector<HTMLDetailsElement>('.guide-tour')!;
    this.root.querySelector('[data-guide-setup]')?.addEventListener('click', () => {
      tour.open = false;
      tour.querySelector('summary')?.focus();
    });
    tour.addEventListener('toggle', () => {
      const label = tour.querySelector('.guide-tour-label');
      if (label) label.textContent = tour.open ? t('Back to setup') : t('See how Nabsun works');
      if (tour.isConnected) this.root.scrollTop = 0;
    });
    this.root.querySelector('[data-guide-back]')!.addEventListener('click', () => this.showStep(this.step - 1, true));
    this.root.querySelector('[data-guide-next]')!.addEventListener('click', () => this.showStep(this.step + 1, true));
  }

  openGuide() {
    const tour = this.root.querySelector<HTMLDetailsElement>('.guide-tour');
    if (!tour) return;
    this.showStep(0);
    tour.open = true;
  }

  private renderConfirmation(settings: Settings) {
    const names: Partial<Record<Settings['provider'], string>> = {
      local: 'Local AI',
      openai: 'OpenAI',
      anthropic: 'Anthropic',
      ollama: 'Ollama',
    };
    const account = ASSISTANT_ACCOUNT_NAMES[settings.provider];
    const current = account ? `your ${account} account` : names[settings.provider] ?? 'your current assistant';
    this.root.innerHTML = `
      <div class="guide-heading"><span class="welcome-eyebrow">ONE QUICK CONFIRMATION</span><span class="guide-duration">Your existing setup is preserved.</span></div>
      <h1>Keep what works. Choose what fits.</h1>
      <p class="welcome-intro">You are currently using ${escapeHtml(current)}. Keep it exactly as it is, or choose the optional private model now that Nabsun downloads it only when you ask.</p>
      <div id="local-model-offer" class="local-model-offer"></div>
      <p class="local-model-announcement" role="status" data-local-model-announcement></p>
      <p class="setup-confirmation-note">Nothing else changes: your tabs, chats, permissions, connected accounts, and browser data stay in place.</p>
      <p class="welcome-status" role="status"></p>`;
    this.addLanguagePicker(settings);
    this.renderModelOffer();
  }

  private updateDownloadProgress(status: LocalModelStatus): boolean {
    const progress = this.root.querySelector<HTMLProgressElement>('#local-model-offer [data-local-progress]');
    const copy = this.root.querySelector('#local-model-offer [data-local-progress-copy]');
    if (!progress || !copy) return false;
    const percent = Math.min(100, Math.floor(status.downloadedBytes / status.totalBytes * 100));
    const label = `${percent}% of ${localModelSize(status.totalBytes)}`;
    if (progress.value !== percent) progress.value = percent;
    if (copy.textContent !== label) copy.textContent = label;
    return true;
  }

  private renderModelOffer() {
    const root = this.root.querySelector<HTMLElement>('#local-model-offer');
    if (!root) return;
    const focused = document.activeElement;
    const modelChoiceFocused = focused instanceof HTMLInputElement && this.modelPicker.root.contains(focused);
    const status = this.modelStatus;
    const size = localModelSize(status?.totalBytes ?? LOCAL_MODEL.bytes);
    const sun = '<span class="local-model-sun" aria-hidden="true"><span></span></span>';
    const keepAction = this.reconfirming ? 'keep' : 'skip';
    const keepLabel = this.reconfirming ? 'Keep current setup' : 'Just browse';
    const progressKeepLabel = this.reconfirming ? 'Keep current setup' : 'Browse while it finishes';
    const accountButtons = '<button class="ghost" data-model-action="codex-cli">Sign in with ChatGPT</button><button class="ghost" data-model-action="claude-cli">Sign in with Claude</button><button class="ghost" data-model-action="copilot-cli">Sign in with GitHub Copilot</button><button class="ghost" data-model-action="company-ai">Use your company’s AI</button>';
    let card: string;
    let reportOffer = '';
    let browseLabel = keepLabel;
    if (!status) {
      card = `<div class="local-model-card is-checking">${sun}<div><h2>AI on this computer</h2>
        ${this.modelCheckFailed ? '<p role="alert">Could not check the local model.</p>' : '<p>Checking whether Local AI is ready.</p>'}</div>
        ${this.modelCheckFailed ? '<button class="ghost local-model-cta" data-model-action="retry-status">Try again</button>' : ''}</div>`;
    } else if (status.state === 'ready') {
      const source = status.source === 'custom' ? 'Your selected model is ready.' : status.source === 'bundled' ? 'Your included model is ready.' : 'Your private model is downloaded and ready.';
      const readyName = status.source === 'managed' || status.source === 'bundled' ? status.displayName : t('AI on this computer');
      card = `<div class="local-model-card is-ready">${sun}<div><h2>${escapeHtml(readyName)}</h2><p>${t(source)} ${t('Best for short, simple tasks.')}</p></div>
        <button class="ghost local-model-cta" data-model-action="local">Start with local AI</button></div>`;
      if (status.selectionLocked) card += '<button class="ghost" data-model-action="local-settings">Switch to Local AI and open Settings</button>';
    } else if (status.state === 'downloading' || status.state === 'verifying') {
      const percent = Math.min(100, Math.floor(status.downloadedBytes / status.totalBytes * 100));
      const verifying = status.state === 'verifying';
      browseLabel = progressKeepLabel;
      card = `<div class="local-model-card is-progress">${sun}<div class="local-model-progress-copy"><h2 role="status">${verifying ? 'Checking the download' : 'Downloading Local AI'}</h2><p ${verifying ? '' : 'data-local-progress-copy'}>${verifying ? 'Nabsun verifies the model before it can run.' : `${percent}% of ${size}`}</p><progress ${verifying ? '' : 'data-local-progress'} aria-label="Local AI download progress" max="100" value="${verifying ? 100 : percent}"></progress></div>
        <button class="ghost local-model-cta" data-model-action="cancel">Cancel download</button></div>`;
    } else {
      const partial = status.downloadedBytes > 0;
      const failed = status.state === 'failed';
      card = `<div class="local-model-card is-offer">${sun}<div><h2>AI on this computer</h2><p>No account needed. Best for short tasks, and may respond slowly on computers with less memory or a slower processor.</p></div>
        <button class="ghost local-model-cta" data-model-action="download"${status.selectionLocked ? ' disabled' : ''}>${failed && !status.selectionLocked ? 'Try download again' : partial ? 'Resume local AI download' : t('Download AI for this computer ({size})').replace('{size}', size)}</button></div>
        <p class="welcome-status" data-model-download-status role="alert" ${!failed && !this.modelDownloadError ? 'hidden' : ''}>${escapeHtml(t(this.modelDownloadError || (failed ? status.error ?? 'The download did not finish. Please try again.' : '')))}</p>
        ${status.source === 'custom' ? '<button class="ghost" data-model-action="local-settings">Switch to Local AI and open Settings</button>' : ''}`;
      if (failed && status.failure) {
        reportOffer = '<div class="local-model-actions"><button class="ghost" type="button" data-download-report>Send download report</button><span class="local-model-note" data-download-report-status role="status">Shares the model, failure stage, error code, app version, and operating system.</span></div>';
      }
    }
    const canDiscard = status && status.state !== 'downloading' && status.state !== 'verifying' &&
      (status.hasPartialDownload || (status.state !== 'ready' && status.source !== 'custom' && status.downloadedBytes > 0));
    root.innerHTML = `<div class="welcome-account-choices" role="group" aria-label="Connect an assistant">${accountButtons}</div>
      ${card}${status?.fallbackModelName ? `<p class="hint">${escapeHtml(status.fallbackModelName)}. ${t('Your existing model remains available until the selected model is ready.')}</p>` : ''}<div data-model-picker></div>${reportOffer}
      ${canDiscard ? '<button class="ghost" data-model-action="discard-partial">Discard partial download</button><p class="welcome-status" data-discard-status role="alert" hidden></p>' : ''}
      <div class="local-model-actions"><button class="welcome-skip" data-model-action="${keepAction}">${browseLabel}</button></div>`;
    translateUI(root);
    if (status && status.state !== 'downloading' && status.state !== 'verifying') {
      const picker = this.modelPicker;
      picker.update(status, this.completing);
      root.querySelector('[data-model-picker]')!.append(picker.root);
      translateUI(picker.root);
      if (modelChoiceFocused) picker.root.querySelector<HTMLInputElement>('input:checked')?.focus({ preventScroll: true });
    }
    const report = root.querySelector<HTMLButtonElement>('[data-download-report]');
    if (report && status?.failure) {
      const { stage, code } = status.failure;
      const reportStatus = root.querySelector<HTMLElement>('[data-download-report-status]')!;
      report.addEventListener('click', async () => {
        if (this.completing) return;
        report.disabled = true;
        reportStatus.textContent = 'Sending report…';
        try {
          await window.nabsun.config.submitFeedback({
            category: 'bug',
            message: `Local AI download failed. Model: ${status.modelId ?? 'unknown'}. Stage: ${stage}. Error code: ${code}.`,
            email: '',
            diagnostics: true,
          });
          reportStatus.textContent = t('Download report sent.');
        } catch {
          reportStatus.textContent = t('Could not send the report. Please try again.');
          report.disabled = false;
        }
      });
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-model-action]')) {
      button.addEventListener('click', () => {
        if (this.completing) return;
        const action = button.dataset.modelAction!;
        if (action === 'retry-status') {
          void this.checkModel();
        } else if (action === 'download') {
          if (status?.selectionLocked) return;
          const revision = this.modelRevision;
          this.modelDownloadError = '';
          const feedback = root.querySelector<HTMLElement>('[data-model-download-status]')!;
          feedback.hidden = true;
          button.disabled = true;
          void window.nabsun.localModel.download(status?.modelId).then(next => {
            if (revision !== this.modelRevision) return;
            this.modelStatus = next;
            this.renderModelOffer();
          }).catch(() => {
            if (revision !== this.modelRevision) return;
            this.modelDownloadError = 'Could not start the Local AI download. Try again.';
            feedback.textContent = t(this.modelDownloadError);
            feedback.hidden = false;
            button.disabled = false;
          });
        } else if (action === 'cancel') {
          window.nabsun.localModel.cancel();
        } else if (action === 'discard-partial') {
          button.disabled = true;
          void window.nabsun.localModel.discardPartial().catch(() => {
            const feedback = root.querySelector<HTMLElement>('[data-discard-status]');
            if (feedback) {
              feedback.textContent = t('Could not discard the partial download. Try again.');
              feedback.hidden = false;
            }
            const retry = root.querySelector<HTMLButtonElement>('[data-model-action="discard-partial"]');
            if (retry) retry.disabled = this.completing;
          });
        } else {
          void this.complete(action);
        }
      });
    }
    if (this.completing) root.querySelectorAll('button').forEach(button => { button.disabled = true; });
  }

  private showStep(step: number, focus = false) {
    this.step = Math.max(0, Math.min(2, step));
    this.root.scrollTop = 0;
    for (const tab of this.root.querySelectorAll<HTMLButtonElement>('[data-guide-step]')) {
      const selected = Number(tab.dataset.guideStep) === this.step;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focus) tab.focus();
    }
    for (let index = 0; index < 3; index++) this.root.querySelector<HTMLElement>(`#guide-panel-${index}`)!.hidden = index !== this.step;
    this.root.querySelector<HTMLElement>('[data-guide-back]')!.hidden = this.step === 0;
    const next = this.root.querySelector<HTMLButtonElement>('[data-guide-next]')!;
    next.hidden = this.step === 2;
    next.textContent = this.step === 0 ? 'Next: Try a task →' : 'Next: Stay in control →';
    translateUI(next);
    this.root.querySelector('.guide-progress')!.textContent = `Section ${this.step + 1} of 3`;
  }

  private renderAgreement(settings: Settings) {
    this.root.innerHTML = `
      <section class="usage-agreement" aria-labelledby="usage-agreement-heading">
        <span class="welcome-eyebrow">BEFORE YOU START</span>
        <h1 id="usage-agreement-heading">Before you use the assistant</h1>
        <div class="agreement-points">
          <article><h2>AI can make mistakes</h2><p>Check the results before relying on them.</p></article>
          <article><h2>You can review important actions</h2><p>Nabsun asks before taking actions that need your approval. You can stop a task at any time.</p></article>
          <article><h2>Check what you share</h2><p>An online assistant receives the messages, pages, and files you share with it.</p></article>
        </div>
        <details><summary>More about permissions and privacy</summary>
          <p>Approval settings control when Nabsun asks before acting. Built-in file tools can only use folders you connect. Stop cancels pending work and cannot undo completed actions.</p>
          <p>Local AI runs on this computer. Online assistants have their own terms, fees, and limits. AI can follow misleading instructions on websites, so review forms, messages, and file changes carefully.</p>
        </details>
        <label class="agreement-accept"><input id="usage-agreement-check" type="checkbox"> <span>I understand how Nabsun uses AI and the access I choose.</span></label>
        <div class="actions"><button class="primary" id="usage-agreement-continue" disabled>Agree and continue</button><button class="ghost" id="usage-agreement-browse">Just browse</button><button class="ghost" id="usage-agreement-exit">Exit Nabsun</button></div>
        <p id="usage-agreement-status" class="welcome-status" role="status" aria-live="polite"></p>
      </section>`;
    this.addLanguagePicker(settings);
    const check = this.root.querySelector<HTMLInputElement>('#usage-agreement-check')!;
    const proceed = this.root.querySelector<HTMLButtonElement>('#usage-agreement-continue')!;
    check.addEventListener('change', () => { proceed.disabled = !check.checked; });
    this.root.querySelector('#usage-agreement-exit')!.addEventListener('click', () => window.nabsun.window.close());
    this.root.querySelector('#usage-agreement-browse')!.addEventListener('click', () => void this.complete('skip'));
    proceed.addEventListener('click', async () => {
      if (!check.checked) return;
      proceed.disabled = true; check.disabled = true;
      try {
        const next = await window.nabsun.settings.set({ usageAgreementVersion: USAGE_AGREEMENT_VERSION });
        this.render(next);
      } catch {
        this.root.querySelector('#usage-agreement-status')!.textContent = t('Could not save your choice. Please try again.');
        proceed.disabled = false; check.disabled = false;
      }
    });
    check.focus();
  }

  private updateExample() {
    const example = examples[this.selectedExample];
    this.root.querySelector('#guide-prompt')!.textContent = example.prompt;
    this.root.querySelector('#guide-example-note')!.textContent = example.note;
    const list = this.root.querySelector('#guide-task-steps')!;
    list.replaceChildren(...example.steps.map(text => { const item = document.createElement('li'); item.textContent = text; return item; }));
    translateUI(this.root);
    for (const button of this.root.querySelectorAll('[data-guide-example]')) button.setAttribute('aria-pressed', String(Number((button as HTMLElement).dataset.guideExample) === this.selectedExample));
  }

  private async complete(action: string) {
    if (this.completing) return;
    this.completing = true;
    const buttons = this.root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
    buttons.forEach(button => button.disabled = true);
    this.modelPicker.update(this.modelStatus, true);
    const setupStatus = this.root.querySelector('.welcome-status[role="status"]')!;
    setupStatus.textContent = '';
    try {
      const next = await window.nabsun.settings.set({
        onboardingCompleted: true,
        setupConfirmationVersion: SETUP_CONFIRMATION_VERSION,
        ...(action === 'local' || action === 'local-settings' ? { provider: 'local' as const } : {}),
      });
      const account = action === 'codex-cli' || action === 'claude-cli' || action === 'copilot-cli' ? action : undefined;
      this.finish(next, action === 'company-ai' ? 'company-ai' : account || action === 'local-settings' ? 'settings' : action === 'keep' ? 'resume' : action === 'skip' ? 'browse' : 'chat',
        action === 'local' ? t('What can you help me do in this browser?') : action === 'example' ? t(examples[this.selectedExample].prompt) : undefined,
        account);
    } catch {
      setupStatus.textContent = t('Could not save setup. Please try again.');
      buttons.forEach(button => { button.disabled = false; });
    } finally {
      this.completing = false;
      if (setupStatus.textContent) this.renderModelOffer();
    }
  }
}
