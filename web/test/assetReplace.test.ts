import { describe, expect, it } from 'vitest';
import { replacementFile } from '../src/lib/assetReplace';

const hero = { name: 'Hero', fileName: 'hero_idle.png', kind: 'image' as const };

describe('replacementFile', () => {
  it("takes the asset's file name, whatever the dropped file is called", () => {
    const f = replacementFile(hero, new File(['x'], 'hero_idle_v7_final.png', { type: 'image/png' }));
    expect(f).toBeInstanceOf(File);
    expect((f as File).name).toBe('hero_idle.png');
    expect((f as File).type).toBe('image/png');
  });

  it("keeps the new file's extension", () => {
    expect((replacementFile(hero, new File(['x'], 'new.webp', { type: 'image/webp' })) as File).name).toBe('hero_idle.webp');
  });

  it('refuses a file of another kind', () => {
    expect(replacementFile(hero, new File(['x'], 'jump.wav', { type: 'audio/wav' }))).toMatch(/isn't a picture/);
  });

  it('reads the kind from the name when the browser gives no type', () => {
    expect(replacementFile(hero, new File(['x'], 'b.jpg'))).toBeInstanceOf(File);
  });
});
