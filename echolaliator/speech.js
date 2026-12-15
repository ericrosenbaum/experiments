// Thin wrapper around the browser's speech recogniser (Chrome, Edge, Safari).
// It runs alongside the audio capture; the two are matched up by time.
export function createSpeech({ onInterim, onFinal, onStatus }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { onStatus('speech recognition is not available in this browser'); return null; }
  const rec = new SR();
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = navigator.language || 'en-US';
  let on = true, lastActivity = 0, utteranceStart = 0, waiter = null;

  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i], text = r[0].transcript.trim();
      const now = performance.now();
      if (!utteranceStart) utteranceStart = now;
      lastActivity = now;
      if (!r.isFinal) { onInterim(text); continue; }
      const started = utteranceStart;
      utteranceStart = 0;
      onInterim('');
      if (!text) continue;
      if (waiter) { const w = waiter; waiter = null; w(text); } else onFinal(text, started);
    }
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { on = false; onStatus('speech recognition was blocked'); }
  };
  rec.onend = () => { if (on) { try { rec.start(); } catch {} } }; // Chrome stops after a while; keep it going
  try { rec.start(); onStatus('listening for speech'); } catch { onStatus('speech recognition could not start'); }

  return {
    get lastActivity() { return lastActivity; },
    // Resolves with the next final transcript, or null if none arrives in time.
    waitFinal(ms) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => { waiter = null; resolve(null); }, ms);
        waiter = (text) => { clearTimeout(timer); resolve(text); };
      });
    },
  };
}
