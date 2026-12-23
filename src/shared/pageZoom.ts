export const pageZoomOptions = [67, 80, 90, 100, 110, 125, 150, 175, 200] as const;

export type PageZoom = typeof pageZoomOptions[number];

export function isPageZoom(value: unknown): value is PageZoom {
  return pageZoomOptions.some(percent => percent === value);
}
