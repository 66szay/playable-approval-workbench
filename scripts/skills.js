import { createRequire } from 'node:module';
import { read } from './templates.js';
const { zipSync } = createRequire(import.meta.url)('../vendor/fflate/fflate-0.8.2.min.js');

export function filesForDistribution() {
  const skills = {
    'playable-review-workbench': ['SKILL.md', 'agents/openai.yaml'],
    'playable-workbench-dev': [
      'SKILL.md',
      'agents/openai.yaml',
      'scripts/delivery.py',
      'scripts/autoplay_preview.py',
      'scripts/project_versions.py',
    ],
    'playable-parameter-shell': [
      'SKILL.md',
      'agents/openai.yaml',
      'assets/PcParamsManager.ts',
      'assets/supply.html',
      'scripts/workbench_params.py',
    ],
  };
  return Object.fromEntries(
    Object.entries(skills).map(([name, files]) => {
      const entries = {};
      for (const file of files) {
        const key = name + '/' + file;
        // Ship the exact writer that the project settings panel offers.
        entries[key] = Buffer.from(read(file === 'scripts/project_versions.py' ? file : 'src/skills/' + key));
      }
      return [name, Buffer.from(zipSync(entries, { mtime: new Date(2000, 0, 1) }))];
    }),
  );
}
