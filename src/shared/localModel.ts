import manifest from './localModel.json';

export const LOCAL_MODEL = Object.freeze({
  ...manifest, url: `https://huggingface.co/${manifest.repo}/resolve/${manifest.revision}/${manifest.file}`,
});
export const localModelSize = (bytes: number) => `${(bytes / 1_000_000_000).toFixed(1)} GB`;

export type LocalModelSource = 'custom' | 'bundled' | 'managed';

export interface LocalModelStatus {
  selectionLocked?: boolean;
  hasManagedDownload?: boolean;
  hasPartialDownload?: boolean;
  state: 'available' | 'downloading' | 'verifying' | 'ready' | 'failed';
  source?: LocalModelSource;
  downloadedBytes: number;
  totalBytes: number;
  displayName: string;
  error?: string;
  failure?: { stage: 'download' | 'verification'; code: string };
}
