import { describe, expect, it } from 'vitest';
import { getLegendData } from '@/components/report/components/Legend';
import {
  countRenderedBessFeatures,
  imageDataHasBessPurple,
  MIN_BESS_PURPLE_PIXELS,
} from '@/components/report/utils/bessMapScreenshot';

function pixels(count: number, rgba: [number, number, number, number]): number[] {
  const data: number[] = [];
  for (let i = 0; i < count; i += 1) {
    data.push(...rgba);
  }
  return data;
}

describe('bess map screenshot guards', () => {
  it('rejects a legend-sized purple swatch and accepts a real BESS stroke', () => {
    const legendOnly = [
      ...pixels(40, [124, 58, 237, 255]),
      ...pixels(200, [40, 80, 40, 255]),
    ];
    const mapStroke = pixels(MIN_BESS_PURPLE_PIXELS, [124, 58, 237, 255]);

    expect(imageDataHasBessPurple(legendOnly)).toBe(false);
    expect(imageDataHasBessPurple(mapStroke)).toBe(true);
  });

  it('counts rendered BESS layers only', () => {
    const map = {
      getLayer: (id: string) => (id === 'infra-bess-distribution-1mi-line' ? {} : null),
      queryRenderedFeatures: ({ layers }: { layers: string[] }) =>
        layers.includes('infra-bess-distribution-1mi-line') ? [{}, {}] : [],
    };

    expect(countRenderedBessFeatures(map)).toBe(2);
    expect(countRenderedBessFeatures(null)).toBe(0);
  });

  it('returns the BESS legend for the report screenshot tab id', () => {
    expect(getLegendData('distribution-bess')?.title).toBe('BESS Distribution Lines');
    expect(getLegendData('electrical-distribution-bess')?.items?.[0]?.color).toBe('#7C3AED');
  });
});
