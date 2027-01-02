export const interfaceLanguages = ['en', 'es', 'ar', 'hi', 'ja', 'ko', 'zh-CN', 'ru'] as const;
export type InterfaceLanguage = typeof interfaceLanguages[number];

export function isInterfaceLanguage(value: unknown): value is InterfaceLanguage {
  return interfaceLanguages.some(language => language === value);
}

export type AssistantReplyLanguage = 'match' | 'interface' | InterfaceLanguage;

export function isAssistantReplyLanguage(value: unknown): value is AssistantReplyLanguage {
  return value === 'match' || value === 'interface' || isInterfaceLanguage(value);
}

export const languageNamesInEnglish: Record<InterfaceLanguage, string> = {
  en: 'English', es: 'Spanish', ar: 'Arabic', hi: 'Hindi', ja: 'Japanese',
  ko: 'Korean', 'zh-CN': 'Simplified Chinese', ru: 'Russian',
};
