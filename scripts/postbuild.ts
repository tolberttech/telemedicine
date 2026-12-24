// 1. Compress every file once at build time. 2. Write the service worker with the exact list of files to keep on the phone.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const dist = join(import.meta.dirname, '../dist');
const files = (readdirSync(dist, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).filter((f) => /\.(js|css|html|svg|png|webmanifest)$/.test(f) && f !== 'sw.js');
const version = createHash('sha256').update(files.map((f) => f + createHash('sha256').update(readFileSync(join(dist, f))).digest('hex')).join()).digest('hex').slice(0, 12);
const sw = join(dist, 'sw.js');
writeFileSync(sw, readFileSync(sw, 'utf8').replace('__VERSION__', version).replace('/*__FILES__*/', files.filter((f) => f !== 'index.html' && f !== 'icon-512.png' && !/\/(clinic|admin)-/.test(f)).map((f) => JSON.stringify('/' + f)).join(',')));

let total = 0;
for (const f of [...files, 'sw.js']) {
  if (f.endsWith('.png')) { total += readFileSync(join(dist, f)).length; continue; }
  const raw = readFileSync(join(dist, f));
  const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } });
  writeFileSync(join(dist, f + '.br'), br);
  writeFileSync(join(dist, f + '.gz'), gzipSync(raw, { level: 9 }));
  total += br.length;
  console.log(`${f.padEnd(40)} ${(raw.length / 1024).toFixed(1)} kB -> ${(br.length / 1024).toFixed(1)} kB`);
}
console.log(`Whole app, first visit: ${(total / 1024).toFixed(0)} kB`);
