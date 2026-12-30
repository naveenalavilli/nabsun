export const VOICE_RATE = 16000;
export const VOICE_MAX_SAMPLES = VOICE_RATE * 60;
export interface VoiceLanguage {
  code: string;
  name: string;
}
export interface VoiceAvailability {
  available: boolean;
  languages: VoiceLanguage[];
  help: string;
}
export interface VoiceEvent {
  requestId: string;
  sessionId: string;
  type: 'listening' | 'transcribing' | 'text' | 'error' | 'ended';
  text?: string;
}
