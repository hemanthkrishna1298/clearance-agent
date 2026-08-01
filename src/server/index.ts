import 'dotenv/config';
import express from 'express';
import { resolveCodes } from './codes';
import { checkEligibility } from './stedi';
import { explainEstimate } from './explain';
import { writeback, listCases } from './medplum';

const app = express();
app.use(express.json({ limit: '4mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    keys: {
      stedi: !!process.env.STEDI_API_KEY,
      anthropic: !!process.env.ANTHROPIC_API_KEY,
      deepgram: !!process.env.DEEPGRAM_API_KEY,
      medplum: !!process.env.MEDPLUM_CLIENT_ID && !!process.env.MEDPLUM_CLIENT_SECRET,
    },
  });
});

app.get('/api/cases', async (_req, res) => {
  try {
    res.json(await listCases());
  } catch (err) {
    res.status(501).json({ error: String(err) });
  }
});

app.post('/api/resolve-codes', async (req, res) => {
  try {
    res.json(await resolveCodes(String(req.body.description ?? '')));
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post('/api/eligibility', async (req, res) => {
  try {
    res.json(await checkEligibility(req.body.case, req.body.codes));
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.post('/api/explain', async (req, res) => {
  try {
    res.json(await explainEstimate(req.body.estimate, req.body.patientFirstName));
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get('/api/deepgram-token', async (_req, res) => {
  const key = process.env.DEEPGRAM_API_KEY;
  if (!key) {
    res.status(501).json({ error: 'DEEPGRAM_API_KEY not set' });
    return;
  }
  // Preferred: short-lived token via /v1/auth/grant (requires a key whose
  // role permits granting — Member/Owner). If the key can't grant (403),
  // fall back to handing the key itself to the localhost demo client with
  // the 'token' subprotocol. Acceptable for a hackathon demo only; a
  // properly-scoped key restores the ephemeral path automatically.
  try {
    const r = await fetch('https://api.deepgram.com/v1/auth/grant', {
      method: 'POST',
      headers: { Authorization: `Token ${key}` },
    });
    if (!r.ok) throw new Error(`grant ${r.status}: ${await r.text()}`);
    const grant = (await r.json()) as { access_token: string };
    res.json({ access_token: grant.access_token, token_type: 'bearer', ephemeral: true });
  } catch (err) {
    console.warn('[deepgram] ephemeral grant unavailable, serving dev fallback:', String(err).slice(0, 160));
    res.json({ access_token: key, token_type: 'token', ephemeral: false });
  }
});

app.post('/api/writeback', async (req, res) => {
  try {
    res.json(await writeback(req.body));
  } catch (err) {
    res.status(501).json({ error: String(err) });
  }
});

const port = 8787;
app.listen(port, () => {
  console.log(`[server] listening on http://localhost:${port}`);
});
