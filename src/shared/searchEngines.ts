export const searchEngines = {
  google: 'Google',
  bing: 'Bing',
  duckduckgo: 'DuckDuckGo',
  custom: 'Custom search engine',
} as const;

export type SearchEngine = keyof typeof searchEngines;

export function isSearchEngine(value: unknown): value is SearchEngine {
  return typeof value === 'string' && Object.hasOwn(searchEngines, value);
}

export function validSearchTemplate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048 || /[\s'"\\<>]/.test(value)) return false;
  if (value.split('{query}').length !== 2) return false;
  const queryAt = value.indexOf('?');
  if (queryAt < 0 || value.indexOf('{query}') <= queryAt) return false;
  const token = 'NABSUN_QUERY_PLACEHOLDER';
  if (value.includes(token)) return false;
  const url = URL.parse(value.replace('{query}', token));
  return Boolean(url?.protocol === 'https:' && !url.username && !url.password && !url.hash &&
    [...url.searchParams.values()].some(part => part.includes(token)));
}
