import 'dotenv/config';

const key = process.env.STEDI_API_KEY;
if (!key) throw new Error('no STEDI_API_KEY');

async function main() {
  for (const q of ['stedi agent', 'stedi']) {
    const url = `https://healthcare.us.stedi.com/2024-04-01/payers/search?query=${q}&pageSize=10`;
    const r = await fetch(url, { headers: { Authorization: key! } });
    const j = (await r.json()) as { items?: Record<string, unknown>[] };
    console.log(`\n=== ${q} (HTTP ${r.status}) ===`);
    for (const item of j.items ?? []) {
      const p = (item as { payer: Record<string, unknown> }).payer;
      console.log(p.stediId, '|', p.displayName, '|', p.primaryPayerId, '|', JSON.stringify(p.aliases));
    }
  }
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
