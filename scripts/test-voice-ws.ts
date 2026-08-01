/** Headless probe of the Deepgram Voice Agent handshake: auth + Settings.
 *  Usage: npx tsx scripts/test-voice-ws.ts [listenModel] [listenVersion]
 *  Prints server messages for ~6s. No audio involved. */
import 'dotenv/config';

const key = process.env.DEEPGRAM_API_KEY;
if (!key) throw new Error('no DEEPGRAM_API_KEY');

const listenModel = process.argv[2] ?? 'nova-3';
const listenVersion = process.argv[3];

const listenProvider: Record<string, unknown> = { type: 'deepgram', model: listenModel };
if (listenVersion) listenProvider.version = listenVersion;

const ws = new WebSocket('wss://agent.deepgram.com/v1/agent/converse', ['token', key]);
ws.binaryType = 'arraybuffer';

ws.onopen = () => {
  console.log('OPEN — listen:', JSON.stringify(listenProvider));
  ws.send(
    JSON.stringify({
      type: 'Settings',
      audio: {
        input: { encoding: 'linear16', sample_rate: 24000 },
        output: { encoding: 'linear16', sample_rate: 24000, container: 'none' },
      },
      agent: {
        listen: {
          provider:
            process.argv[4] === 'bare'
              ? listenProvider
              : process.argv[4] === 'keyterms'
                ? { ...listenProvider, keyterms: ['deductible', 'coinsurance', 'copay', 'colonoscopy', 'Aetna', 'Priya'] }
                : {
                    ...listenProvider,
                    keyterms: ['deductible', 'coinsurance', 'copay', 'colonoscopy', 'Aetna', 'Priya', 'out-of-pocket'],
                    smart_format: true,
                  },
        },
        think: {
          provider: { type: 'anthropic', model: process.argv[5] ?? 'claude-sonnet-4-5' },
          prompt: 'You are a test agent. Say hello.',
        },
        speak: { provider: { type: 'deepgram', model: 'aura-2-thalia-en' } },
        greeting: 'Connection test.',
      },
    })
  );
};

let audioBytes = 0;
ws.onmessage = (ev) => {
  if (typeof ev.data === 'string') {
    console.log('MSG:', ev.data.slice(0, 260));
  } else {
    audioBytes += (ev.data as ArrayBuffer).byteLength;
  }
};
ws.onerror = () => console.log('WS ERROR');
ws.onclose = (ev) => {
  console.log('CLOSED', ev.code, ev.reason, '| audio bytes:', audioBytes);
  process.exit(0);
};

setTimeout(() => {
  console.log('TIMEOUT | audio bytes:', audioBytes);
  ws.close();
}, 6000);
