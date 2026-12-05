// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { start } from './core';

it('v1 のファイルは data-v="2" が付いても v1 として動く', async () => {
  const bodies: string[] = [];
  const observed = vi.fn();
  (window as any).IntersectionObserver = observed;
  Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: () => false });
  vi.stubGlobal('fetch', async (_u: string, i: RequestInit) => (bodies.push(String(i.body)), {}));
  document.elementFromPoint = () => null;
  document.body.innerHTML = '<section id="hero"></section>';
  const s = document.createElement('script');
  s.setAttribute('data-key', 'pk_test_v1');
  s.setAttribute('data-endpoint', 'https://app.example.com/api/v1/ingest');
  s.setAttribute('data-v', '2');
  start(s);
  await new Promise((r) => setTimeout(r, 50));
  window.dispatchEvent(new Event('pagehide'));
  expect(observed).not.toHaveBeenCalled();
  expect(bodies).toHaveLength(1);
  expect(JSON.parse(bodies[0]!)).not.toHaveProperty('v');
});
