import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length > 0) throw new Error('Usage: pnpm pack:openai <new-directory>');

const source = resolve(import.meta.dirname, '../plugins/pr-kit');
const { version } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
const { description } = JSON.parse(readFileSync(join(source, '.codex-plugin/plugin.json'), 'utf8'));
const plugin = join(destination, 'plugins/pr-kit');

function writeJson(path, value) {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

// A reused directory could retain skills removed from the allowlist.
mkdirSync(destination);
mkdirSync(join(plugin, 'skills/get-pr-comments'), { recursive: true });
for (const file of ['LICENSE', 'skills/get-pr-comments/SKILL.md']) {
  copyFileSync(join(source, file), join(plugin, file));
}
writeJson(join(plugin, 'plugin.json'), {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'pr-kit',
  version,
  description,
});
mkdirSync(join(destination, '.agents/plugins'), { recursive: true });
writeJson(join(destination, '.agents/plugins/marketplace.json'), {
  name: 'oakoss-portable',
  plugins: [
    {
      name: 'pr-kit',
      source: { source: 'local', path: './plugins/pr-kit' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    },
  ],
});
