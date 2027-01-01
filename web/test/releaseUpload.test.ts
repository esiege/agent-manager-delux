import { expect, it } from 'vitest';
import { uploadLength, uploadSize } from '../src/lib/releaseUpload';

it('says sizes and lengths of time in short', () => {
  expect([500 * 1024, 812 * 1024 ** 2, 3.44 * 1024 ** 3, 999.9 * 1024 ** 2].map(uploadSize)).toEqual(['500 KB', '812 MB', '3.4 GB', '1.0 GB']);
  expect([10_000, 24 * 60_000, 65 * 60_000, 120 * 60_000].map(uploadLength)).toEqual(['under a minute', '24 min', '1 h 5 min', '2 h']);
});
