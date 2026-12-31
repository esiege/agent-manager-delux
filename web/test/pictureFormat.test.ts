import { describe, expect, it } from 'vitest';
import { convertsTo, isAnimated, withExtension } from '../src/lib/pictureFormat';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

describe('picture downloads', () => {
  it('converts still pictures to the chosen type, and leaves the rest', () => {
    expect(convertsTo('image/jpeg', 'png')).toBe('image/png');
    expect(convertsTo('image/webp', 'jpg')).toBe('image/jpeg');
    expect(convertsTo('image/png', 'png')).toBeNull();
    expect(convertsTo('image/jpeg', 'original')).toBeNull();
    for (const type of ['image/gif', 'image/svg+xml', 'audio/mpeg', 'video/mp4', 'application/zip', '']) expect(convertsTo(type, 'png')).toBeNull();
  });

  it('changes the extension with the type', () => {
    expect(withExtension('Hero.JPEG', 'image/png')).toBe('Hero.png');
    expect(withExtension('v1.5 logo.webp', 'image/jpeg')).toBe('v1.5 logo.jpg');
    expect(withExtension('v1.5', 'image/png')).toBe('v1.5.png');
  });

  it('knows a moving picture from its first bytes', () => {
    expect(isAnimated(bytes('RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x02'))).toBe(true);
    expect(isAnimated(bytes('RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\x10'))).toBe(false);
    expect(isAnimated(bytes('RIFF\0\0\0\0WEBPVP8 '))).toBe(false);
    expect(isAnimated(bytes('\0\0\0\x20ftypavis'))).toBe(true);
    expect(isAnimated(bytes('\x89PNG....IHDR....acTL....IDAT'))).toBe(true);
    expect(isAnimated(bytes('\x89PNG....IHDR....IDAT..acTL'))).toBe(false);
  });
});
