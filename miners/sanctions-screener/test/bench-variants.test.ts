import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dropLastWord, reverseWords, seededRng, typo } from '../bench/variants.ts';
import { withinOneEditForTest } from './helpers-edit.ts';

test('the seeded generator is deterministic and in [0, 1)', () => {
  const a = seededRng(7);
  const b = seededRng(7);
  const xs = Array.from({ length: 50 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 50 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(xs, Array.from({ length: 50 }, seededRng(8)));
});

test('a typo is one edit inside the first long word, never in its first two letters', () => {
  const rng = seededRng(1);
  for (let i = 0; i < 200; i++) {
    const out = typo(rng, 'KATANGA, Germain')!;
    const [first, second] = out.split(' ');
    assert.equal(second, 'Germain');
    assert.ok(first!.startsWith('KA'), out);
    assert.ok(withinOneEditForTest(first!.toLowerCase(), 'katanga'), out);
  }
  assert.equal(typo(rng, 'Li Wei'), null, 'no word of six letters');
});

test('drops the last word only for names of three or more words, and reverses word order', () => {
  assert.equal(dropLastWord('PRIGOZHIN, Yevgeniy Viktorovich'), 'PRIGOZHIN Yevgeniy');
  assert.equal(dropLastWord('Kim Jong'), null);
  assert.equal(reverseWords('KATANGA, Germain'), 'Germain KATANGA');
});
