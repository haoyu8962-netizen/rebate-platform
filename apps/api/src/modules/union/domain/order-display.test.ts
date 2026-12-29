// B1-08zzp: cleaning of the display fields; synthetic values only.
import { expect, it } from 'vitest';
import { displayPercentBp, orderDisplay } from './order-display.ts';

it('a picture address is upgraded to https and kept only when it parses', () => {
  const image = (image_url: unknown) => orderDisplay({ image_url }).image_url;
  expect(image('//img.example.test/a.jpg')).toBe('https://img.example.test/a.jpg');
  expect(image('http://img.example.test/a.jpg')).toBe('https://img.example.test/a.jpg');
  for (const bad of ['https://img.example.test:bad/a.jpg', 'https://', 'ftp://x/a', '/a.jpg', 7])
    expect(image(bad)).toBeNull();
});

it('a percentage text becomes bp; a text that is not one is no rate', () => {
  expect(displayPercentBp('4.50')).toBe(450n);
  expect(displayPercentBp('--')).toBeNull();
  expect(orderDisplay({ commission_rate_bp: 10_001n }).commission_rate_bp).toBeNull();
});
