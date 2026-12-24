import { DEFAULT_LOCAL_MODEL_ID, LOCAL_MODELS, isLocalModelId, localModelSize, type LocalModelStatus } from '../../shared/localModel';
import { t } from './i18n';

export function localModelPicker(onChange: (status: LocalModelStatus) => void) {
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Local AI model');
  for (const [id, model] of Object.entries(LOCAL_MODELS)) {
    select.append(new Option(`${model.name} · ${localModelSize(model.bytes)}`, id));
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  const error = document.createElement('p');
  error.className = 'local-model-choice-error';
  error.setAttribute('role', 'alert');
  const root = document.createElement('div');
  root.className = 'local-model-picker';
  root.append(select, hint, error);
  let status: LocalModelStatus | null = null;
  let saving = false;
  const update = (next: LocalModelStatus | null) => {
    status = next;
    select.value = next?.modelId ?? DEFAULT_LOCAL_MODEL_ID;
    select.disabled = saving || !next || next.selectionLocked === true;
    hint.textContent = t(next?.source === 'custom' ? 'Clear your custom model file in Advanced settings to choose a download.'
      : next?.source === 'managed' ? 'Remove the downloaded model before switching.'
      : 'Qwen is smaller. Granite is better at following browser instructions and may take longer to start.');
  };
  select.addEventListener('change', async () => {
    const id = select.value;
    if (!isLocalModelId(id) || saving || select.disabled) return;
    saving = true;
    select.disabled = true;
    error.textContent = '';
    try { onChange(await window.nabsun.localModel.select(id)); }
    catch { error.textContent = t('Could not switch models. Finish any Local AI task and try again.'); }
    finally { saving = false; update(status); }
  });
  return { root, update };
}
