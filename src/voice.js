// SpeechRecognition returns a list of phrase segments, not just one transcript.
// The list can replace interim segments as recognition improves them.
export function voicePhrase(results, finalOnly = false) {
  return Array.from(results || [])
    .filter(result => !finalOnly || result.isFinal !== false)
    .map(result => String(result?.[0]?.transcript || '').trim())
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}
