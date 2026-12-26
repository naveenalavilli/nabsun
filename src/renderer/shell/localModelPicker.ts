import { DEFAULT_LOCAL_MODEL_ID, LOCAL_MODELS, isLocalModelId, localModelSize, type LocalModelStatus } from '../../shared/localModel';
import { translateUI } from './i18n';
import { errorMessage } from './errorMessage';

export function localModelPicker(onChange: (status: LocalModelStatus) => void, showChoices = false) {
  const controls = showChoices ? document.createElement('fieldset') : document.createElement('select');
  if (controls instanceof HTMLFieldSetElement) {
    controls.className = 'local-model-choices';
    const legend = document.createElement('legend');
    legend.textContent = 'Local AI model';
    controls.append(legend);
  } else controls.setAttribute('aria-label', 'Local AI model');
  for (const [id, model] of Object.entries(LOCAL_MODELS)) {
    const label = `${model.name} · ${localModelSize(model.bytes)}`;
    if (controls instanceof HTMLSelectElement) controls.append(new Option(label, id));
    else {
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'local-model-choice';
      radio.value = id;
      const choice = document.createElement('label');
      choice.append(radio, label);
      controls.append(choice);
    }
  }
  const hint = document.createElement('p');
  hint.className = 'hint';
  const error = document.createElement('p');
  error.className = 'local-model-choice-error';
  error.setAttribute('role', 'alert');
  const root = document.createElement('div');
  root.className = 'local-model-picker';
  root.append(controls, hint, error);
  let status: LocalModelStatus | null = null;
  let saving = false;
  let locked = false;
  const sync = () => {
    const selected = status?.modelId ?? DEFAULT_LOCAL_MODEL_ID;
    if (controls instanceof HTMLSelectElement) controls.value = selected;
    else for (const radio of controls.querySelectorAll('input')) radio.checked = radio.value === selected;
    controls.disabled = locked || !status || status.selectionLocked === true;
    hint.textContent = status?.state === 'downloading' || status?.state === 'verifying' ? 'Cancel the download to switch models.'
      : status?.source === 'custom' ? 'Clear your custom model file in Advanced settings to choose a download.'
      : status?.fallbackModelName ? 'Your existing model remains available until the selected model is ready.'
      : status?.hasManagedDownload || status?.source === 'managed' ? 'Switch models without removing this download. Downloaded models stay available until you remove them.'
      : status?.state !== 'ready' && (status?.hasPartialDownload || status?.downloadedBytes) && !status.selectionLocked
        ? 'Starting a different model download replaces the unfinished download.'
      : 'Qwen is smaller. Granite is better at following browser instructions and may take longer to start.';
    translateUI(hint);
  };
  const update = (next: LocalModelStatus | null, disabled = false) => {
    status = next;
    locked = disabled;
    sync();
  };
  controls.addEventListener('change', async event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLSelectElement)) return;
    const id = input.value;
    if (saving) { sync(); return; }
    if (!isLocalModelId(id) || controls.disabled) return;
    saving = true;
    controls.setAttribute('aria-busy', 'true');
    error.textContent = '';
    try { onChange(await window.nabsun.localModel.select(id)); }
    catch (cause) {
      const message = errorMessage(cause, '');
      const known = ['Wait for the current Local AI task to finish.',
        'Finish the current download or clear the custom model before switching.',
        'Free up space on this computer, then try saving your model choice again.',
        'Local AI is still closing. Try again in a moment.'];
      error.textContent = known.includes(message) ? message : 'Could not save your model choice. Try again.';
      translateUI(error);
    }
    finally {
      saving = false;
      controls.removeAttribute('aria-busy');
      sync();
    }
  });
  return { root, update };
}
