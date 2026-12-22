// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import type { GroupedProperties } from '@/components/map/BasePopup';
import { processBessDistributionLineFeatureGroups } from '@/components/map/popup/BessDistributionLinePopup';
import { escapeHtml, safeHttpUrl } from '@/components/map/popupUtils';

// Same interpolation as CombinedPopup.renderGroupedProperties, which hands the
// result to mapbox Popup.setHTML without escaping.
const renderLikeCombinedPopup = (grouped: GroupedProperties): DocumentFragment => {
  const template = document.createElement('template');
  template.innerHTML = `<table>${Object.entries(grouped)
    .map(
      ([groupName, props]) => `<tbody><tr><td>${groupName}</td></tr>${Object.entries(props)
        .map(([key, value]) => `<tr><td>${key}</td><td>${value}</td></tr>`)
        .join('')}</tbody>`,
    )
    .join('')}</table>`;
  return template.content;
};

const expectNoActiveContent = (root: DocumentFragment) => {
  expect(root.querySelectorAll('img, svg, script, iframe').length).toBe(0);
  root.querySelectorAll('*').forEach((el) => {
    Array.from(el.attributes).forEach((attr) => {
      expect(attr.name.toLowerCase().startsWith('on')).toBe(false);
    });
  });
  root.querySelectorAll('a').forEach((a) => {
    expect(a.getAttribute('href')).toMatch(/^https?:\/\//);
  });
};

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );
  });

  it('handles non-string values', () => {
    expect(escapeHtml(13.2)).toBe('13.2');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('safeHttpUrl', () => {
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://x" onmouseover="alert(1)',
    '//evil.example',
    'not a url',
    '',
  ])('rejects %s', (value) => {
    expect(safeHttpUrl(value)).toBeNull();
  });

  it('accepts http(s) URLs', () => {
    expect(safeHttpUrl('https://example.com/feeder/123')).toBe('https://example.com/feeder/123');
    expect(safeHttpUrl('http://example.com')).toBe('http://example.com/');
  });
});

describe('BESS distribution line popup escaping', () => {
  const hostile = '<img src=x onerror=alert(1)>';

  const tabs = processBessDistributionLineFeatureGroups([
    {
      properties: {
        category: 'Charging',
        owner_name: hostile,
        sub_category: '<svg onload=alert(1)>',
        raw: JSON.stringify({
          gridforce_url: 'https://x" onmouseover="alert(1)',
          path_quote_url: 'https://example.com/a"onmouseover="alert(1)',
          script_url: 'javascript:alert(1)',
          note: hostile,
          install_date: hostile,
          [hostile]: 'value under a hostile key',
          nested: { '<svg onload=alert(1)>': 'nested value', inner_note: hostile },
        }),
      },
    },
  ]);

  it('produces a tab for the feature', () => {
    expect(tabs).toHaveLength(1);
  });

  it('renders no active content from values, labels, sub_category or owner_name', () => {
    expectNoActiveContent(renderLikeCombinedPopup(tabs[0].grouped));
  });

  it('shows hostile values as visible text', () => {
    const text = renderLikeCombinedPopup(tabs[0].grouped).textContent ?? '';
    expect(text).toContain(hostile);
    expect(text).toContain('javascript:alert(1)');
    expect(text).toContain('value under a hostile key');
  });
});

describe('BESS distribution line popup keeps normal behaviour', () => {
  const tabs = processBessDistributionLineFeatureGroups([
    {
      properties: {
        category: 'Charging',
        owner_name: 'national grid',
        sub_category: 'feeder level',
        raw: JSON.stringify({
          feeder_voltage_kv: 13.2,
          gridforce_feeder_url: 'https://example.com/hidden',
          feeder_dg_refresh_date: '3/5/2025',
          hosting_capacity_map: 'https://example.com/feeder/123?a=1&b=2',
          notes: 'A & B',
        }),
      },
    },
  ]);
  const section = tabs[0].grouped['Other Details — Feeder Level'];

  it('still applies label renames and hides', () => {
    expect(section).toBeDefined();
    expect(section['Feeder Voltage (kV)']).toBe('13.2');
    expect(section['Gridforce Feeder Url']).toBeUndefined();
  });

  it('still normalises dates', () => {
    expect(section['Feeder Dg Refresh Date']).toBe('03/05/2025');
  });

  it('renders http(s) values as working links', () => {
    const anchors = renderLikeCombinedPopup(tabs[0].grouped).querySelectorAll('a');
    expect(anchors).toHaveLength(1);
    expect(anchors[0].getAttribute('href')).toBe('https://example.com/feeder/123?a=1&b=2');
    expect(anchors[0].textContent).toBe('https://example.com/feeder/123?a=1&b=2');
    expect(anchors[0].getAttribute('target')).toBe('_blank');
    expect(anchors[0].getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('escapes exactly once', () => {
    const text = renderLikeCombinedPopup(tabs[0].grouped).textContent ?? '';
    expect(text).toContain('A & B');
    expect(text).not.toContain('&amp;');
  });
});
