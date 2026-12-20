export interface UpdateStatus {
  currentVersion: string;
  state: 'idle' | 'current' | 'available' | 'unsupported' | 'error';
  latestVersion?: string;
}

export interface UpdateInstaller {
  url: string;
  filename: string;
}
