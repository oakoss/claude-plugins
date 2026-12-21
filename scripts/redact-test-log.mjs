import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

const values = Object.entries(process.env)
  .filter(([key]) =>
    /token|secret|password|passwd|credential|auth|cookie|key|connection_string/i.test(key),
  )
  .flatMap(([, value]) => value.split(/\r?\n/))
  .filter(Boolean);

const credentials = [
  /(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|access[_-]?key|signature|credential|private[_-]?key)["']?\s*[:=]/i,
  /\b(?:bearer|basic)\s+\S+|:\/\/[^/\s]+@|--(?:token|password|api-key)\s+|::add-mask::/i,
  /(?:gh[pousr]_|github_pat_|npm_|glpat-|\bsk-|xox[baprs]-|AKIA|ASIA)[\w-]{8,}|eyJ[\w-]+\.[\w-]+\.[\w-]+/,
];

let privateKey = false;
for await (const raw of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const line = stripVTControlCharacters(raw);
  const mask = /^::add-mask::(.+)$/i.exec(line)?.[1];
  if (mask) values.push(...mask.split(/%0[AD]/i).filter(Boolean));
  if (/-----BEGIN .*PRIVATE KEY-----/.test(line)) privateKey = true;
  const hide =
    privateKey ||
    values.some((value) => line.includes(value)) ||
    credentials.some((pattern) => pattern.test(line));
  if (/-----END .*PRIVATE KEY-----/.test(line)) privateKey = false;
  console.log(hide ? '[REDACTED]' : line);
}
