'use strict';
// Makes `npm start` work from a fresh clone: if the dataset isn't on disk yet,
// download it once. After that, commit data/service-usage.json to run offline.

const fs = require('node:fs');
const path = require('node:path');

const FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'service-usage.json');
const URL = 'https://hiring.safeai.global/datasets/service-usage.json';

async function main() {
  if (fs.existsSync(FILE)) return;
  console.log(`Dataset not found at ${FILE}; downloading ${URL} ...`);
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (!Array.isArray(JSON.parse(text))) throw new Error('Downloaded file is not a JSON array');
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, text);
  console.log('Saved.');
}

main().catch((err) => {
  console.error(`Could not download the dataset (${err.message}).`);
  console.error(`Download it manually from ${URL} and save it as ${FILE}`);
  process.exit(1);
});
