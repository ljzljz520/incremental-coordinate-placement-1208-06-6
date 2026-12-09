#!/usr/bin/env node
/**
 * Generate fixtures/stage-slips-600.json plus the two per-wing raw route texts
 * (fixtures/stage-left.txt, stage-right.txt). The data is built by the same
 * src/stage/fixture.js used by the browser demo and the tests, so the embedded
 * expected verdicts are computed with the production deviation math.
 *
 * Run: npm run stage:fixture
 */

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { buildStageFixture } from '../src/stage/fixture.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(here, '..', 'fixtures');

const fixture = buildStageFixture();

const jsonPath = join(fixturesDir, 'stage-slips-600.json');
writeFileSync(jsonPath, `${JSON.stringify(fixture, null, 2)}\n`);
writeFileSync(join(fixturesDir, 'stage-left.txt'), fixture.routes.left);
writeFileSync(join(fixturesDir, 'stage-right.txt'), fixture.routes.right);

const e = fixture.expected;
console.log(
  `wrote ${fixture.name}: ${fixture.counts.slips} slips ` +
    `(${fixture.routes.left.split('\n').filter(Boolean).length} L records, ` +
    `${fixture.routes.right.split('\n').filter(Boolean).length} R records), ` +
    `${fixture.counts.cancels} cancels, ${fixture.counts.revises} revises`,
);
console.log(
  `expected verdict: ${e.passed} passed (<=1cm), ${e.failed} out of tolerance; ` +
    `L ${e.bySide.L.passed}/${e.bySide.L.total}, R ${e.bySide.R.passed}/${e.bySide.R.total}`,
);
console.log(`  ${jsonPath}`);
