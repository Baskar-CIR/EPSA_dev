import mapboxgl from 'mapbox-gl';
import { GroupedProperties } from '../BasePopup';
import { api } from '@/lib/api';

export interface CombinedTabSpec {
  key: string;
  title: string;
  groupedProperties: GroupedProperties;
  // We keep the feature outside (caller can use it on tab change to highlight)
}

interface CombinedPopupProps {
  map: mapboxgl.Map;
  lngLat: mapboxgl.LngLat;
  initialTabs: CombinedTabSpec[];
  onActiveTabChange?: (key: string) => void;
  getFooterForTab?: (key: string) => string | null; // returns HTML for footer button(s)
}

export class CombinedPopup extends mapboxgl.Popup {
  private tabs: Map<string, CombinedTabSpec> = new Map();
  private activeKey: string | null = null;
  private onActiveTabChange?: (key: string) => void;
  private getFooterForTab?: (key: string) => string | null;
  private isLoading: boolean = false; // when true, show loading text instead of nav
  /** One delegated click listener on the popup root (survives inner DOM rebuilds). */
  private rootClickBound = false;

  constructor({ map, lngLat, initialTabs, onActiveTabChange, getFooterForTab }: CombinedPopupProps) {
    // ~25% narrower than 560px so long URLs wrap to 2–3 lines instead of stretching the box.
    super({ closeButton: true, closeOnClick: false, closeOnMove: false, maxWidth: '420px', className: 'custom-popup' });
    this.onActiveTabChange = onActiveTabChange;
    this.getFooterForTab = getFooterForTab;

    // Seed tabs
    initialTabs.forEach(t => this.tabs.set(t.key, t));
    this.activeKey = initialTabs[0]?.key ?? null;

    // Render
    this.setLngLat(lngLat).setHTML(this.renderHtml()).addTo(map);

    // Bind once on the popup root; retry on next tick if Mapbox has not mounted yet.
    this.attachTabHandlers();
    setTimeout(() => {
      this.attachTabHandlers();
      // Kick off any async rendering (e.g. signed image URLs) after DOM is present.
      this.resolveAsyncContent({ attempt: 0 });
    }, 0);
  }

  public upsertTab(tab: CombinedTabSpec, makeActiveIfNone = false) {
    this.tabs.set(tab.key, tab);
    if (!this.activeKey && makeActiveIfNone) this.activeKey = tab.key;
    this.updateDom();
  }

  public setLoading(isLoading: boolean) {
    this.isLoading = isLoading;
    this.updateDom();
  }

  public setActiveTab(key: string) {
    if (!this.tabs.has(key)) return;
    this.activeKey = key;
    this.updateDom();
    if (this.onActiveTabChange) this.onActiveTabChange(key);
    // Active tab changed; resolve any async content for this tab.
    this.resolveAsyncContent({ attempt: 0 });
  }

  private updateDom() {
    const el = this.getElement();
    if (el) {
      el.querySelector('.popup-container')?.replaceWith(this.htmlToElement(this.renderContainerHtml()));
      this.attachTabHandlers();
      // Re-render replaces DOM; resolve async content again.
      this.resolveAsyncContent({ attempt: 0 });
    } else {
      // If element missing (edge case), re-render everything
      this.setHTML(this.renderHtml());
      this.attachTabHandlers();
      this.resolveAsyncContent({ attempt: 0 });
    }
  }

  private renderHtml(): string {
    return this.renderContainerHtml();
  }

  private renderContainerHtml(): string {
    const tabs = Array.from(this.tabs.values());
    const keys = Array.from(this.tabs.keys());
    const active = this.activeKey ?? tabs[0]?.key ?? '';
    const activeIndex = Math.max(0, keys.indexOf(active)) + 1;
    const total = keys.length;
    const showNav = total > 1 && !this.isLoading;
    const showNavContainer = this.isLoading || total > 1;
    const counterText = `${activeIndex} of ${total}`;
    const activeTitle = tabs.find(t => t.key === active)?.title || 'Feature Details';

    const tabBodies = tabs
      .map(t => `
        <div class="tab-pane ${t.key === active ? 'active' : ''}" data-pane="${t.key}" style="display:${t.key === active ? 'block' : 'none'};">
          ${this.renderGroupedProperties(t.groupedProperties)}
        </div>
      `)
      .join('');

    const footerHtml = this.getFooterForTab ? (this.getFooterForTab(active) || '') : '';

    const navHtml = this.isLoading
      ? `<span class="nav-loading" style="font-size:12px;opacity:.85;display:flex;align-items:center;gap:6px;">
           <div class="loading-dots">
             <div class="dot"></div>
             <div class="dot"></div>
             <div class="dot"></div>
             <div class="dot"></div>
           </div>
         </span>`
      : (showNav
        ? `<span class="nav-counter" style="font-size:12px;opacity:.85">${counterText}</span>
           <button class="nav-btn prev" title="Previous" aria-label="Previous" data-nav="prev" style="padding:2px 6px;">◀</button>
           <button class="nav-btn next" title="Next" aria-label="Next" data-nav="next" style="padding:2px 6px;">▶</button>`
        : '');

    const scopedStyles = `
      <style>
        .custom-popup .popup-nav .nav-btn {
          background: transparent;
          color: #fff;
          border: 1px solid rgba(255,255,255,0.25);
          border-radius: 4px;
          cursor: pointer;
          transition: background-color .15s ease, border-color .15s ease, transform .05s ease;
        }
        .custom-popup .popup-nav .nav-btn:hover { 
          background: rgba(255,255,255,0.15);
          border-color: rgba(255,255,255,0.4);
        }
        .custom-popup .popup-nav .nav-btn:active { transform: translateY(1px); }
        .custom-popup .popup-nav .nav-btn:disabled { opacity: .5; cursor: default; }
        
        .custom-popup .loading-dots {
          display: flex;
          align-items: center;
          gap: 4px;
        }
        
        .custom-popup .loading-dots .dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background-color: #ffffff;
          animation: loading-dots 1.4s infinite ease-in-out both;
        }
        
        .custom-popup .loading-dots .dot:nth-child(1) {
          animation-delay: -0.32s;
        }
        
        .custom-popup .loading-dots .dot:nth-child(2) {
          animation-delay: -0.16s;
        }
        
        .custom-popup .loading-dots .dot:nth-child(3) {
          animation-delay: 0s;
        }
        
        .custom-popup .loading-dots .dot:nth-child(4) {
          animation-delay: 0.16s;
        }
        
        @keyframes loading-dots {
          0%, 80%, 100% {
            transform: scale(0.8);
            opacity: 0.5;
          }
          40% {
            transform: scale(1.2);
            opacity: 1;
          }
        }
      </style>
    `;

    return `
      <div class="popup-container">
        ${scopedStyles}
        <div class="popup-title">
          <div class="popup-titlebar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-right:28px;">
            <div>${activeTitle}</div>
            <div class="popup-nav" style="display:flex;gap:8px;align-items:center;${showNavContainer ? '' : 'display:none;'}">
              ${navHtml}
            </div>
          </div>
        </div>
        <div class="popup-tabs" style="display:none;"></div>
        <div class="popup-scroll-container">
          <div class="popup-content">${tabBodies}</div>
        </div>
        ${footerHtml ? `<div class="popup-buttons">${footerHtml}</div>` : ''}
      </div>
    `;
  }

  /**
   * Bind a single delegated click handler on the Mapbox popup root element.
   * updateDom() replaces `.popup-container`, so per-button addEventListener used to
   * stack (constructor setTimeout + upsert/setLoading) and made ▶ fire navigate twice
   * on the first click (Charging → Discharging → Charging). Delegation avoids that.
   */
  private attachTabHandlers() {
    const root = this.getElement();
    if (!root || this.rootClickBound) return;

    root.addEventListener('click', (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;

      const navBtn = target.closest<HTMLElement>('.nav-btn[data-nav]');
      if (navBtn && root.contains(navBtn)) {
        e.stopPropagation();
        const dir = navBtn.getAttribute('data-nav');
        if (dir === 'next') this.navigate(1);
        else if (dir === 'prev') this.navigate(-1);
        return;
      }

      const parcelBtn = target.closest<HTMLElement>('.add-to-aoi-btn');
      if (parcelBtn && root.contains(parcelBtn)) {
        e.stopPropagation();
        root.dispatchEvent(new CustomEvent('combinedpopup:parcel:add', { bubbles: true }));
      }
    });

    this.rootClickBound = true;
  }

  /**
   * Resolve async content embedded in HTML tables (e.g. datacenter signed image URLs).
   * This is intentionally "best-effort" and does not block popup rendering.
   */
  private resolveAsyncContent(params: { attempt: number }) {
    // Only try when DOM exists.
    const container = this.getElement();
    if (!container) {
      if (params.attempt < 10) {
        setTimeout(() => this.resolveAsyncContent({ attempt: params.attempt + 1 }), 50);
      }
      return;
    }

    // Resolve datacenter image for the active pane if present.
    const activeKey = this.activeKey ?? '';
    const activePane = container.querySelector<HTMLElement>(`.tab-pane[data-pane="${activeKey}"]`);
    if (!activePane) {
      if (params.attempt < 10) {
        setTimeout(() => this.resolveAsyncContent({ attempt: params.attempt + 1 }), 50);
      }
      return;
    }
    this.resolveDatacenterImageInPane(activePane);
  }

  private async resolveDatacenterImageInPane(pane: HTMLElement): Promise<void> {
    try {
      const slot = pane.querySelector<HTMLElement>('.dc-image-slot[data-dc-image-path]');
      if (!slot) return;

      // Prevent duplicate requests across re-renders/tab switches.
      if (slot.getAttribute('data-dc-image-loading') === '1') return;
      if (slot.getAttribute('data-dc-image-loaded') === '1') return;

      const path = slot.getAttribute('data-dc-image-path')?.trim();
      if (!path) return;

      slot.setAttribute('data-dc-image-loading', '1');
      const resp = await api.get<{ signed_url?: string }>('/datacenters/signed-image-url', {
        params: { path },
      });
      const signedUrl = (resp.data?.signed_url || '').trim();
      if (!signedUrl) {
        slot.innerHTML = '<span class="text-muted">Image unavailable</span>';
        slot.removeAttribute('data-dc-image-loading');
        return;
      }

      slot.innerHTML = `<img src="${signedUrl}" alt="Datacenter image" class="dc-image" onerror="this.style.display='none'"/>`;
      slot.setAttribute('data-dc-image-loaded', '1');
      slot.removeAttribute('data-dc-image-loading');
    } catch {
      const slot = pane.querySelector<HTMLElement>('.dc-image-slot[data-dc-image-path]');
      if (slot) {
        slot.innerHTML = '<span class="text-muted">Image unavailable</span>';
        slot.removeAttribute('data-dc-image-loading');
      }
    }
  }

  private renderGroupedProperties(grouped: GroupedProperties): string {
    return `
      <table class="popup-table">
        ${Object.entries(grouped)
          .map(([groupName, properties]) => `
            <tbody>
              ${groupName ? `
              <tr class="group-header">
                <td colspan="2" class="popup-group-header">${groupName}</td>
              </tr>` : ''}
              ${Object.entries(properties)
                .map(([key, value]) => `
                  <tr>
                    <td class="popup-label"><strong>${key}</strong></td>
                    <td class="popup-value">${String(value).startsWith('<a') ? value : value}</td>
                  </tr>
                `)
                .join('')}
            </tbody>
          `)
          .join('')}
      </table>
    `;
  }

  private htmlToElement(html: string): HTMLElement {
    const template = document.createElement('template');
    template.innerHTML = html.trim();
    return template.content.firstElementChild as HTMLElement;
  }

  private navigate(direction: 1 | -1) {
    const keys = Array.from(this.tabs.keys());
    if (keys.length === 0) return;
    const active = this.activeKey ?? keys[0];
    const idx = Math.max(0, keys.indexOf(active));
    const nextIdx = (idx + (direction === 1 ? 1 : -1) + keys.length) % keys.length;
    this.setActiveTab(keys[nextIdx]);
  }
}


