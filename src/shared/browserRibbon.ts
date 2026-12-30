export type RibbonAction = 'screenshot' | 'zoom-in' | 'zoom-out' | 'zoom-reset' | 'copy-link' | 'print';
export interface RibbonResult { message: string; canceled?: boolean }
