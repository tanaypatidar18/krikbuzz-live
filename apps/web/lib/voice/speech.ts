/**
 * Browser Web Speech API capability detection and safe text sanitization helpers.
 * Keeps speech logic testable in Node/Vitest without requiring a microphone or browser DOM.
 */

export interface SpeechRecognitionResultItem {
  readonly transcript: string;
  readonly confidence: number;
}

export interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly 0?: SpeechRecognitionResultItem;
}

export interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  readonly error: string;
  readonly message?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

interface SpeechWindowLike {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
  speechSynthesis?: unknown;
  SpeechSynthesisUtterance?: unknown;
}

export function getSpeechRecognitionConstructor(
  win: SpeechWindowLike | undefined = typeof window !== 'undefined'
    ? (window as unknown as SpeechWindowLike)
    : undefined,
): SpeechRecognitionConstructor | null {
  if (!win) return null;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(
  win: SpeechWindowLike | undefined = typeof window !== 'undefined'
    ? (window as unknown as SpeechWindowLike)
    : undefined,
): boolean {
  return getSpeechRecognitionConstructor(win) !== null;
}

export function isSpeechSynthesisSupported(
  win: SpeechWindowLike | undefined = typeof window !== 'undefined'
    ? (window as unknown as SpeechWindowLike)
    : undefined,
): boolean {
  if (!win) return false;
  return Boolean(win.speechSynthesis && win.SpeechSynthesisUtterance);
}

/**
 * Strips excessive whitespace and control characters before sending recognized
 * speech to the input box or passing assistant text to speech synthesis.
 */
export function sanitizeSpeechText(raw: string, maxLength = 280): string {
  let withoutControls = '';
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    withoutControls += code <= 0x1f || code === 0x7f ? ' ' : ch;
  }
  const cleaned = withoutControls.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, maxLength).trim();
}

export function mapSpeechErrorMessage(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow mic access in your browser or type your question.';
    case 'no-speech':
      return 'No speech was detected. Try speaking closer to the microphone or type your question.';
    case 'audio-capture':
      return 'No microphone was found on this device. You can still type your question.';
    case 'network':
      return 'Speech recognition network error. Please try again or type your question.';
    case 'aborted':
      return 'Listening stopped.';
    default:
      return 'Voice input encountered an error. You can edit or type your question manually.';
  }
}
