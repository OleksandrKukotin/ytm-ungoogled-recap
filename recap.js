import { buildReport, splitStorage, yearsIn } from './stats.js';

const $ = (id) => document.getElementById(id);
let all = {};
let report = null;

function download(name, obj) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function range(value) {
  if (value === 'all') return {};
  const y = Number(value);
  return { from: new Date(y, 0, 1).getTime(), to: new Date(y + 1, 0, 1).getTime() };
}

function render() {
  report = buildReport(all, range($('period').value));
  $('out').textContent = JSON.stringify(report, null, 2);
}

async function load() {
  all = await browser.storage.local.get(null);
  const { plays } = splitStorage(all);
  const years = yearsIn(plays);
  const keep = $('period').value;
  $('period').replaceChildren(
    ...years.reverse().map((y) => new Option(String(y), String(y))),
    new Option('All time', 'all')
  );
  if (keep && [...$('period').options].some((o) => o.value === keep)) $('period').value = keep;
  $('status').textContent = `${plays.length} plays stored`;
  render();
}

$('period').addEventListener('change', render);
$('download').addEventListener('click', () => download(`ytm-recap-${$('period').value}.json`, report));
$('export').addEventListener('click', () =>
  download(`ytm-raw-${new Date().toISOString().slice(0, 10)}.json`, { format: 'ytm-ungoogled-recap/1', data: all }));
$('importBtn').addEventListener('click', () => $('import').click());
$('import').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const data = parsed.data || parsed;
    const items = Object.fromEntries(Object.entries(data).filter(([k]) => /^[pt]:/.test(k)));
    await browser.storage.local.set(items); // merge: same keys overwrite, nothing is deleted
    $('status').textContent = `Imported ${Object.keys(items).length} entries`;
    await load();
  } catch (err) {
    $('status').textContent = 'Import failed: ' + err.message;
  }
  e.target.value = '';
});

load();
