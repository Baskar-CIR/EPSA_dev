import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

import {
  EXPLORER_PACK,
  FREE_PACK,
  INFRASTRUCTURE_PACK,
  LAYER_KEY_PACK,
  MARKET_INTELLIGENCE_PACK,
  PACK_LAYER_KEYS,
  ENFORCEMENT_START,
  isLayerLocked,
  packForLayerKey,
  packLayerEntries,
  LAYER_DISPLAY_GROUPS,
  LAYER_PACK_CHECKOUT_ENABLED,
} from '@/constants/layerPacks';
import { LAYER_CONFIGS } from '@/components/map/config/layerConfig';

const PANEL = path.resolve(__dirname, '../components/map/LayerPanel.tsx');

/** Every layer the user can tick in the map panel. */
function panelToggleKeys(): Set<string> {
  const source = readFileSync(PANEL, 'utf-8');
  const keys = [...source.matchAll(/handleLayerToggle\('([A-Za-z0-9_]+)'\)/g)].map((m) => m[1]);
  return new Set(keys);
}

describe('layer pack catalog', () => {
  it('matches the advertised pack layer counts', () => {
    // Explorer contributes 20 keys against 22 catalog layers: "Google Street View"
    // and "Archaeological Places (State)" have no state key to gate.
    expect(PACK_LAYER_KEYS[FREE_PACK]).toHaveLength(3);
    expect(PACK_LAYER_KEYS[EXPLORER_PACK]).toHaveLength(20);
    expect(PACK_LAYER_KEYS[INFRASTRUCTURE_PACK]).toHaveLength(29);
    expect(PACK_LAYER_KEYS[MARKET_INTELLIGENCE_PACK]).toHaveLength(17);
  });

  it('assigns each layer to exactly one pack', () => {
    const keys = Object.values(PACK_LAYER_KEYS).flat();
    expect(keys).toHaveLength(69);
    expect(new Set(keys).size).toBe(69);
  });

  it('covers every toggle in LayerPanel, and invents none', () => {
    const panel = panelToggleKeys();
    const catalog = new Set(Object.keys(LAYER_KEY_PACK));
    const bundledSourceKeys = new Set(['stateOpportunityZones']);

    const missingFromCatalog = [...panel].filter((k) => !catalog.has(k)).sort();
    const notInPanel = [...catalog]
      .filter((k) => !panel.has(k) && !bundledSourceKeys.has(k))
      .sort();

    expect({ missingFromCatalog, notInPanel }).toEqual({
      missingFromCatalog: [],
      notInPanel: [],
    });
  });
});

describe('isLayerLocked', () => {
  // Relative to the catalog, so moving the go-live date does not break these.
  const AFTER = ENFORCEMENT_START + 86_400_000;
  const BEFORE = ENFORCEMENT_START - 86_400_000;

  it('locks a paid layer for a Basic org that owns no pack', () => {
    expect(isLayerLocked('wetland', { planType: 'basic', ownedPacks: [], now: AFTER })).toBe(true);
  });

  it('unlocks a paid layer once its pack is owned', () => {
    expect(
      isLayerLocked('wetland', { planType: 'basic', ownedPacks: [EXPLORER_PACK], now: AFTER })
    ).toBe(false);
  });

  it('keeps a different pack locked', () => {
    expect(
      isLayerLocked('broadband', { planType: 'basic', ownedPacks: [EXPLORER_PACK], now: AFTER })
    ).toBe(true);
  });

  it('never locks free layers', () => {
    for (const key of PACK_LAYER_KEYS[FREE_PACK]) {
      expect(isLayerLocked(key, { planType: 'basic', ownedPacks: [], now: AFTER })).toBe(false);
    }
  });

  it('leaves paid plans untouched', () => {
    for (const planType of ['pro', 'premium', 'enterprise', 'trial']) {
      expect(isLayerLocked('wetland', { planType, ownedPacks: [], now: AFTER })).toBe(false);
    }
  });

  it('does not lock anything before the effective date', () => {
    expect(isLayerLocked('wetland', { planType: 'basic', ownedPacks: [], now: BEFORE })).toBe(false);
  });

  it('leaves unknown layer keys open', () => {
    expect(packForLayerKey('sentimentAnalysis')).toBeNull();
    expect(
      isLayerLocked('sentimentAnalysis', { planType: 'basic', ownedPacks: [], now: AFTER })
    ).toBe(false);
  });
});

const ALL_PACKS = [
  FREE_PACK,
  EXPLORER_PACK,
  INFRASTRUCTURE_PACK,
  MARKET_INTELLIGENCE_PACK,
] as const;

const ADVERTISED: Record<string, number> = {
  [FREE_PACK]: 3,
  [EXPLORER_PACK]: 22,
  [INFRASTRUCTURE_PACK]: 29,
  [MARKET_INTELLIGENCE_PACK]: 17,
};

describe('pack layer listings', () => {
  it('accounts for every layer the pack advertises', () => {
    // Rows are fewer than layers once groups collapse, but the counts on those
    // rows must still add up to what the card claims above the list.
    for (const pack of ALL_PACKS) {
      const total = packLayerEntries(pack).reduce((sum, e) => sum + e.count, 0);
      expect(total).toBe(ADVERTISED[pack]);
    }
  });

  it('names every row, never falling back to a raw state key', () => {
    for (const pack of ALL_PACKS) {
      for (const { name } of packLayerEntries(pack)) {
        expect(name).not.toMatch(/^[a-z][a-zA-Z0-9]*$/); // a bare camelCase key
        expect(name.trim()).not.toBe('');
      }
    }
  });

  it('includes the two Explorer layers that have no checkbox', () => {
    expect(packLayerEntries(EXPLORER_PACK).map((e) => e.name)).toEqual(
      expect.arrayContaining(['Google Street View', 'Archaeological Places (State)'])
    );
  });

  it('shows both Opportunity Zone sources under one map layer control', () => {
    const names = packLayerEntries(MARKET_INTELLIGENCE_PACK).map((e) => e.name);
    expect(names).toContain('Opportunity Zones');
    expect(panelToggleKeys()).toContain('opportunityZones');
    expect(panelToggleKeys()).not.toContain('stateOpportunityZones');

    const config = LAYER_CONFIGS.opportunityZones;
    expect(config.source.type).toBe('raster');
    expect(config.source).toHaveProperty('minzoom', 3);
    const tileUrl = 'tiles' in config.source ? config.source.tiles?.[0] ?? '' : '';
    expect(tileUrl).toContain('LAYERS=epsa:opportunity_zones,epsa:us_s_opportunity_zone');
  });

  it('shows grouped layers as one row, not one row each', () => {
    const names = packLayerEntries(MARKET_INTELLIGENCE_PACK).map((e) => e.name);

    expect(names).toEqual(
      expect.arrayContaining(['County Sentiment Analysis', 'Low Income Communities'])
    );
    // The children must not also appear on their own.
    for (const child of ['BESS', 'Data Center', 'Category 1 Eligibility']) {
      expect(names).not.toContain(child);
    }
    // Energy Community is its own layer in the panel, so it stays a row.
    expect(names).toContain('Energy Community');
  });

  it('collapses the power plant fuel types into one row', () => {
    const entries = packLayerEntries(INFRASTRUCTURE_PACK);
    const names = entries.map((e) => e.name);

    expect(names).toContain('Power Plants');
    // The eleven fuel types must not also appear individually.
    for (const fuel of ['Biomass', 'Natural Gas', 'Nuclear', 'Coal', 'Wind Turbine', 'Other']) {
      expect(names).not.toContain(fuel);
    }
    expect(entries.find((e) => e.name === 'Power Plants')?.count).toBe(11);
  });

  it('collapses the FCC and FAA layers into one row', () => {
    const entries = packLayerEntries(INFRASTRUCTURE_PACK);
    const names = entries.map((e) => e.name);

    expect(names).toContain('FCC & FAA');
    for (const child of ['AM Stations', 'FM Stations', 'TV Stations', 'ASR Towers', 'FAA Obstacles']) {
      expect(names).not.toContain(child);
    }
    expect(entries.find((e) => e.name === 'FCC & FAA')?.count).toBe(5);
    // 29 layers across 15 rows once both groups collapse.
    expect(entries).toHaveLength(15);
  });

  it('marks how many layers each grouped row stands for', () => {
    const byName = new Map(packLayerEntries(MARKET_INTELLIGENCE_PACK).map((e) => [e.name, e.count]));

    expect(byName.get('County Sentiment Analysis')).toBe(3);
    expect(byName.get('Low Income Communities')).toBe(3);
    expect(byName.get('Energy Community')).toBe(1);
  });

  it('carries the member layers so a grouped row can expand', () => {
    const entries = packLayerEntries(MARKET_INTELLIGENCE_PACK);
    const sentiment = entries.find((e) => e.name === 'County Sentiment Analysis');

    expect(sentiment?.children).toEqual(['BESS', 'Data Center', 'Solar']);
    // An ungrouped row has nothing to expand.
    expect(entries.find((e) => e.name === 'Broadband')?.children).toBeUndefined();
  });

  it('lists exactly as many children as a grouped row counts', () => {
    for (const pack of ALL_PACKS) {
      for (const entry of packLayerEntries(pack)) {
        if (entry.children) expect(entry.children).toHaveLength(entry.count);
      }
    }
  });

  it('only groups keys that exist in the catalog', () => {
    // A typo in a group would silently drop that layer from every listing.
    const known = new Set(Object.keys(LAYER_KEY_PACK));
    for (const group of LAYER_DISPLAY_GROUPS) {
      for (const key of group.keys) {
        expect(known.has(key)).toBe(true);
      }
    }
  });

  it('has checkout switched on before gating starts', () => {
    // This must be true by ENFORCEMENT_START, or Basic users lose layers with no
    // way to buy them back.
    expect(LAYER_PACK_CHECKOUT_ENABLED).toBe(true);
  });
});
