import { describe, expect, it } from 'vitest';
import { TRACKER_GZIP_BUDGET_BYTES, TRACKER_V1_GZIP_BUDGET_BYTES, VOICE_GZIP_BUDGET_BYTES } from '@repo/shared';
import { bundleTracker, bundleVoice, findContractViolations, LICENSE_BANNER, VOICE_LICENSE_BANNER } from '../scripts/bundle';

describe('tracker bundle', () => {
  it(`gzip 後 ${TRACKER_V1_GZIP_BUDGET_BYTES} B 以下で、MIT バナー付きの IIFE になる`, async () => {
    const { code, gzipBytes } = await bundleTracker();
    expect(gzipBytes).toBeLessThanOrEqual(TRACKER_V1_GZIP_BUDGET_BYTES);
    expect(code.startsWith(LICENSE_BANNER)).toBe(true);
    expect(code).not.toMatch(/\bexport\b|\bimport\b/);
  });

  it('現行バンドルは契約違反（application/json・.value 参照）を含まない', async () => {
    const { code } = await bundleTracker();
    expect(findContractViolations(code)).toEqual([]);
  });

  it('違反検出器は application/json と .value を検出する', () => {
    expect(findContractViolations('fetch(u,{headers:{"Content-Type":"application/json"}})')).toHaveLength(1);
    expect(findContractViolations('const v=el.value')).toHaveLength(1);
  });
});

describe('版ごとの成果物', () => {
  it('v2 も上限以下で契約違反が無い。v1 に v2 のコードは入らない', async () => {
    const [v1, v2] = await Promise.all([bundleTracker(1), bundleTracker(2)]);
    expect(v2.gzipBytes).toBeLessThanOrEqual(TRACKER_GZIP_BUDGET_BYTES);
    expect(findContractViolations(v2.code)).toEqual([]);
    for (const { code } of [v1, v2]) expect(code).not.toMatch(/validationMessage|clipboardData|defaultValue|FormData|localStorage|cookie/);
    expect(v2.code.startsWith(LICENSE_BANNER)).toBe(true);
    expect(v2.code).toMatch(/block_view/);
    expect(v1.code).not.toMatch(/block_view|scroll_turn|field_focus|pointerover|IntersectionObserver|data-mt-block|__V2__/);
  });
});

describe('voice bundle', () => {
  it(`gzip 後 ${VOICE_GZIP_BUDGET_BYTES} B 以下・MIT バナー付き IIFE・契約違反なし（.value / application/json）`, async () => {
    const { code, gzipBytes } = await bundleVoice();
    expect(gzipBytes).toBeLessThanOrEqual(VOICE_GZIP_BUDGET_BYTES);
    expect(code.startsWith(VOICE_LICENSE_BANNER)).toBe(true);
    expect(code).not.toMatch(/\bexport\b|\bimport\b/);
    expect(findContractViolations(code)).toEqual([]);
    expect(code).not.toMatch(/localStorage|cookie|FormData/);
    expect(code).toMatch(/data-mt-ignore/);
  });

  it('tracker 本体には voice のコードが入らない（v2 は __mtv だけを公開）', async () => {
    const [v1, v2] = await Promise.all([bundleTracker(1), bundleTracker(2)]);
    expect(v2.code).toMatch(/__mtv/);
    expect(v1.code).not.toMatch(/__mtv/);
    for (const { code } of [v1, v2]) expect(code).not.toMatch(/__mtvoice|api\/v1\/voice/);
  });
});
