/**
 * WS-D — Deepgram Voice Agent client (SPEC §5).
 *
 * Protocol verified against developers.deepgram.com 2026-08-01:
 *   wss://agent.deepgram.com/v1/agent/converse
 *   → Settings message on open (audio config, listen/think/speak, greeting)
 *   → binary frames = agent TTS audio out; we stream mic PCM in
 *   → ConversationText {role, content} for transcript
 *   → FunctionCallRequest / FunctionCallResponse for the one tool
 *
 * The agent's ONLY tool is getEstimate() returning the VoiceBriefing.
 * It reads our numbers. It never computes one.
 *
 * Browser auth: ephemeral token from GET /api/deepgram-token, passed via
 * WebSocket subprotocol ['bearer', token] (browsers cannot set headers).
 */
import type { VoiceBriefing } from '../shared/types';

export type VoiceState = 'connecting' | 'live' | 'ended' | 'error';

export interface VoiceHandlers {
  onTranscript: (speaker: 'agent' | 'patient', text: string) => void;
  onState: (state: VoiceState, detail?: string) => void;
}

export interface VoiceSession {
  stop: () => void;
}

const SAMPLE_RATE = 24000;

function buildPrompt(b: VoiceBriefing): string {
  return [
    `You are a warm, brief patient-financial assistant calling ${b.patientFirstName} ahead of their ${b.serviceDescription} appointment.`,
    'Hard rules:',
    '- Never say a dollar figure that is not in the estimate returned by getEstimate. Never calculate, round, or infer a number.',
    '- Plain language only. No insurance jargon. Keep every reply under three sentences.',
    '- Open by confirming you are speaking with the right person before discussing costs.',
    `- If asked anything you cannot answer from the estimate, offer to have a person from the billing office follow up.`,
    '- Do not give medical advice of any kind.',
    `Context: the appointment is on ${new Date(b.appointmentDate).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}.`,
    'Call getEstimate to retrieve the estimate before discussing any amounts.',
  ].join('\n');
}

export async function startVoiceCall(
  briefing: VoiceBriefing,
  handlers: VoiceHandlers,
  opts?: { greeting?: string }
): Promise<VoiceSession> {
  handlers.onState('connecting');

  const tokenRes = await fetch('/api/deepgram-token');
  if (!tokenRes.ok) throw new Error(`deepgram token: ${tokenRes.status}`);
  const token = (await tokenRes.json()) as { access_token: string; token_type?: 'bearer' | 'token' };

  const ws = new WebSocket('wss://agent.deepgram.com/v1/agent/converse', [
    token.token_type ?? 'bearer',
    token.access_token,
  ]);
  ws.binaryType = 'arraybuffer';

  // --- audio out: queue + schedule agent TTS ---
  const playCtx = new AudioContext({ sampleRate: SAMPLE_RATE });
  void playCtx.resume(); // autoplay policy: the triggering click is our gesture
  let playCursor = 0;
  function playChunk(buf: ArrayBuffer) {
    const int16 = new Int16Array(buf);
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768;
    const audioBuffer = playCtx.createBuffer(1, float32.length, SAMPLE_RATE);
    audioBuffer.getChannelData(0).set(float32);
    const src = playCtx.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(playCtx.destination);
    const startAt = Math.max(playCtx.currentTime, playCursor);
    src.start(startAt);
    playCursor = startAt + audioBuffer.duration;
  }

  // --- audio in: mic → downsample → 16-bit PCM frames ---
  let micStream: MediaStream | null = null;
  let micCtx: AudioContext | null = null;
  let processor: ScriptProcessorNode | null = null;

  async function startMic() {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    micCtx = new AudioContext();
    const source = micCtx.createMediaStreamSource(micStream);
    processor = micCtx.createScriptProcessor(4096, 1, 1);
    const inputRate = micCtx.sampleRate;
    processor.onaudioprocess = (e) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const input = e.inputBuffer.getChannelData(0);
      const ratio = inputRate / SAMPLE_RATE;
      const outLength = Math.floor(input.length / ratio);
      const out = new Int16Array(outLength);
      for (let i = 0; i < outLength; i++) {
        const idx = i * ratio;
        const lo = Math.floor(idx);
        const hi = Math.min(lo + 1, input.length - 1);
        const frac = idx - lo;
        const sample = input[lo] * (1 - frac) + input[hi] * frac;
        out[i] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
      }
      ws.send(out.buffer);
    };
    source.connect(processor);
    processor.connect(micCtx.destination);
  }

  ws.onopen = () => {
    ws.send(
      JSON.stringify({
        type: 'Settings',
        audio: {
          input: { encoding: 'linear16', sample_rate: SAMPLE_RATE },
          output: { encoding: 'linear16', sample_rate: SAMPLE_RATE, container: 'none' },
        },
        agent: {
          // Flux is Deepgram's conversational STT built for voice agents
          // (native turn-taking); requires the v2 listen endpoint. Keyterms
          // boost recognition of the domain words the call hinges on.
          // Verified via scripts/test-voice-ws.ts 2026-08-01.
          listen: {
            provider: {
              type: 'deepgram',
              version: 'v2',
              model: 'flux-general-en',
              keyterms: [
                briefing.patientFirstName,
                'deductible',
                'coinsurance',
                'copay',
                'colonoscopy',
                'out-of-pocket',
                'estimate',
                briefing.serviceDescription,
              ],
            },
          },
          think: {
            provider: { type: 'anthropic', model: 'claude-sonnet-5' },
            prompt: buildPrompt(briefing),
            functions: [
              {
                name: 'getEstimate',
                description:
                  'Returns the computed cost estimate for this patient: itemized lines, total patient responsibility, plain-language explanation, and answers to likely questions. The ONLY source of dollar figures.',
                parameters: { type: 'object', properties: {}, required: [] },
              },
            ],
          },
          speak: { provider: { type: 'deepgram', model: 'aura-2-thalia-en' } },
          greeting:
            opts?.greeting ??
            `Hi, may I ask if this is ${briefing.patientFirstName}? I'm the automated assistant calling from your care team about the cost of your upcoming ${briefing.serviceDescription}.`,
        },
      })
    );
  };

  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      playChunk(event.data);
      return;
    }
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    switch (msg.type) {
      case 'SettingsApplied':
        handlers.onState('live');
        void startMic().catch((err) => handlers.onState('error', `microphone: ${err}`));
        break;
      case 'ConversationText': {
        const role = msg.role === 'assistant' ? 'agent' : 'patient';
        handlers.onTranscript(role, String(msg.content ?? ''));
        break;
      }
      case 'FunctionCallRequest': {
        const calls = (msg.functions ?? []) as { id: string; name: string }[];
        for (const call of calls) {
          ws.send(
            JSON.stringify({
              type: 'FunctionCallResponse',
              id: call.id,
              name: call.name,
              content: JSON.stringify(briefing),
            })
          );
        }
        break;
      }
      case 'Error':
        console.warn('[voice] agent error:', msg);
        handlers.onState('error', String(msg.description ?? 'unknown voice agent error'));
        break;
      case 'Warning':
        console.warn('[voice] agent warning:', msg);
        break;
    }
  };

  ws.onerror = (e) => {
    console.warn('[voice] websocket error', e);
    handlers.onState('error', 'websocket error');
  };
  ws.onclose = (e) => {
    console.warn('[voice] websocket closed', e.code, e.reason);
    handlers.onState('ended');
  };

  function stop() {
    try {
      processor?.disconnect();
      micStream?.getTracks().forEach((t) => t.stop());
      void micCtx?.close();
      void playCtx.close();
    } finally {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    }
  }

  return { stop };
}
