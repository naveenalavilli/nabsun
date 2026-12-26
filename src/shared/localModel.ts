import manifest from './localModel.json';
import granite from './graniteModel.json';

const withDownloadUrl = (pin: typeof manifest) => Object.freeze({
  ...pin, url: `https://huggingface.co/${pin.repo}/resolve/${pin.revision}/${pin.file}`,
});
export const LOCAL_MODELS = Object.freeze({ qwen: withDownloadUrl(manifest), granite: withDownloadUrl(granite) });
export type LocalModelId = keyof typeof LOCAL_MODELS;
export const DEFAULT_LOCAL_MODEL_ID: LocalModelId = 'qwen';
export const LOCAL_MODEL = LOCAL_MODELS[DEFAULT_LOCAL_MODEL_ID];
export function isLocalModelId(value: unknown): value is LocalModelId {
  return typeof value === 'string' && Object.hasOwn(LOCAL_MODELS, value);
}
export const localModelSize = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(1)} GB`;

export type LocalModelSource = 'custom' | 'bundled' | 'managed';

export interface LocalModelStatus {
  modelId?: LocalModelId;
  selectionLocked?: boolean;
  hasManagedDownload?: boolean;
  hasPartialDownload?: boolean;
  /** Verified model used while the selected replacement is unavailable. */
  fallbackModelName?: string;
  state: 'available' | 'downloading' | 'verifying' | 'ready' | 'failed';
  source?: LocalModelSource;
  downloadedBytes: number;
  totalBytes: number;
  displayName: string;
  error?: string;
  failure?: { stage: 'download' | 'verification'; code: string };
}
