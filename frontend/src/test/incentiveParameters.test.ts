import { describe, expect, it } from 'vitest';
import {
  formatAmount,
  formatParameters,
  formatWithUnits,
  parseParameterSets,
} from '@/components/map/incentiveParameters';

const param = (amount: string, units: string, qualifier = '', source = 'Incentive') => ({
  amount,
  units,
  qualifier,
  source,
});

describe('formatAmount', () => {
  it('drops padding zeros and adds thousands separators', () => {
    expect(formatAmount('3000.0000')).toBe('3,000');
    expect(formatAmount('0.2635')).toBe('0.2635');
    expect(formatAmount('6.9900')).toBe('6.99');
  });

  it('returns non-numeric text unchanged', () => {
    expect(formatAmount('varies')).toBe('varies');
  });
});

describe('formatWithUnits', () => {
  it.each([
    ['3000.0000', '$', '$3,000'],
    ['0.3000', '$/kWh', '$0.3/kWh'],
    ['0.0500', '$/kWh (20 years)', '$0.05/kWh (20 years)'],
    ['50.0000', '%', '50%'],
    ['50.0000', '% of cost', '50% of cost'],
    ['25.0000', 'kW-DC', '25 kW-DC'],
    ['15.0000', 'Years', '15 years'],
    ['1.0000', 'Years', '1 year'],
    ['12.0000', '', '12'],
  ])('%s %s -> %s', (amount, units, expected) => {
    expect(formatWithUnits(amount, units)).toBe(expected);
  });
});

describe('formatParameters', () => {
  it('words max and min, and labels System parameters as system size', () => {
    expect(
      formatParameters([param('5000.0000', '$', 'max'), param('25.0000', 'kW', 'max', 'System'), param('10.0000', 'kW', 'min', 'System')]),
    ).toEqual([
      { label: 'Incentive', value: 'Up to $5,000' },
      { label: 'System size', value: '10 kW – 25 kW' },
    ]);
  });

  it('merges a lone min and max with the same units into a range', () => {
    expect(formatParameters([param('6.9900', '%', 'min'), param('10.9900', '%', 'max'), param('15.0000', 'Years', 'max')])).toEqual([
      { label: 'Incentive', value: '6.99% – 10.99%' },
      { label: 'Incentive', value: 'Up to 15 years' },
    ]);
  });

  it('keeps separate rows when a group is not a single min/max pair', () => {
    expect(formatParameters([param('1.0000', '$/W'), param('2.0000', '$/W', 'max'), param('0.5000', '$/W', 'min')])).toHaveLength(3);
  });
});

describe('parseParameterSets', () => {
  const set = {
    id: 7778,
    programId: 22542,
    sectors: [{ id: 23, name: 'Low Income Residential', children: [], parentId: 29, selectable: true, countChildren: 0 }],
    parameters: [{ id: 68460, units: '$', amount: '3000.0000', source: 'Incentive', qualifier: '' }],
    technologies: [
      { id: 7, name: 'Solar Photovoltaics', category: 'Solar Technologies', categoryId: 1, energyCategoryId: 1 },
      { id: 207, name: 'Lithium-ion', category: 'Battery', categoryId: 15, energyCategoryId: 3 },
    ],
  };

  it('keeps only amounts, sector names and technology names', () => {
    expect(parseParameterSets([set])).toEqual([
      {
        values: [{ label: 'Incentive', value: '$3,000' }],
        sectors: ['Low Income Residential'],
        technologies: ['Solar Photovoltaics', 'Lithium-ion'],
      },
    ]);
  });

  it('tolerates missing or malformed data', () => {
    expect(parseParameterSets(null)).toEqual([]);
    expect(parseParameterSets([])).toEqual([]);
    expect(parseParameterSets(['x', 1, { parameters: 'bad' }])).toEqual([]);
  });
});
