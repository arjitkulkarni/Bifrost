import { describe, expect, it } from 'vitest';
import { alwaysSucceeds } from '../../src/checks/commandOutcome';

describe('alwaysSucceeds', () => {
  it.each([
    // Nothing is run at all.
    'true',
    ':',
    'echo ok',
    'echo "npm test && npm run build"',
    'printf done',
    'sleep 1',
    'ls -la',
    'exit 0',
    'exit 0; npm test',
    '# npm test',
    '   ',
    'CI=1 true',
    'env CI=1 true',
    'cross-env CI=1 echo skip',
    'timeout 60 true',
    '/bin/true',
    'C:/tools/true.exe',
    'node -e ""',
    'node -e "process.exit(0)"',
    `node -e "console.log('ok')"`,
    'python -c "pass"',
    'tsc --version',
    'npm -v',
    'true && true',
    'echo x > "a b" && echo y',
    // The result is thrown away.
    'npm test || true',
    'npm test||true',
    'npm test || :',
    'npm test || exit 0',
    'npm test || echo "tests failed"',
    'npm test || (echo x; true)',
    '(npm test) || true',
    'npm test || true || npm run x',
    'npm run lint && npm test || true',
    'npm test && echo ok || echo bad',
    'npm test > log.txt || true',
    'npm test>log||true',
    'npm test ; true',
    'npm test;:',
    'npm test\ntrue',
    '(npm test; true)',
    'npm test &',
    'npm test & echo started',
    'npm test | tee out.log',
    'npm test 2>&1 | tail -n 50',
    'sh -c "npm test || true"',
    "bash -lc 'npm test; true'",
    `bash -c "bash -c 'true'"`,
    'cmd /c "npm test || exit /b 0"',
  ])('knows that this cannot fail: %s', (command) => {
    expect(alwaysSucceeds(command)).toBe(true);
  });

  it.each([
    'npm test',
    'npm run build --if-present',
    'npm test --passWithNoTests',
    'npm version patch',
    'npm test && true',
    'true && npm test',
    'echo start; npm test',
    'true & npm test',
    'npm test || exit 1',
    'npm test || npm run retry',
    'vitest run || (echo failed; exit 1)',
    'true || npm test && npm run build',
    'exit 0 && npm test',
    'npm test # || true',
    'npm test>log.txt',
    'npm test 2>&1',
    'npm test | grep -q passed',
    'set -e; npm test; echo done',
    'bash -ec "npm test; echo done"',
    'set -o pipefail; npm test | tee log',
    'bash -euo pipefail -c "npm test | tee log"',
    'node test.js',
    'node -e "process.exit(1)"',
    `node -e "require('./x')"`,
    'cat package.json',
    'ls dist',
    'cd packages/api && npm test',
    'test -f dist/index.js',
    '[ -d dist ]',
    'sh run.sh',
    'cmd /c npm test',
    'cross-env CI=1 vitest run',
    'timeout 60 npm test',
    "eslint . --rule 'no-x: 0'",
    '! npm test',
    'exit 1',
    'exit',
  ])('knows that this can fail: %s', (command) => {
    expect(alwaysSucceeds(command)).toBe(false);
  });

  it.each([
    'npm test ||',
    '|| true',
    '( npm test',
    'npm test )',
    '((',
    'node -e',
    'echo "unterminated && npm test',
    'if npm test; then echo ok; fi',
    'cat <<EOF\ntrue\nEOF',
    `echo ${'x'.repeat(3000)}`,
  ])('claims nothing about what it does not understand: %s', (command) => {
    expect(alwaysSucceeds(command)).toBe(false);
  });

  it('answers quickly whatever the command is made of', () => {
    const units = [
      '(',
      ')',
      '|',
      '&',
      ';',
      '"',
      "'",
      '\\',
      '>',
      '#',
      'sh -c "',
      'true||',
      '$(',
      'a=1 ',
    ];
    const started = performance.now();
    for (const unit of units) alwaysSucceeds(unit.repeat(2000).slice(0, 2000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
