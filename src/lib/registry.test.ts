import { describe, expect, it } from 'vitest';
import { ALL_PORTALS, PLANNED_PRODUCTS, portalsForProduct } from './registry';

describe('registry', () => {
  it('indexes Shield, Oxide, Nyx and PrivacyCash (Ethereum) portals', () => {
    expect(portalsForProduct('shield')).toHaveLength(2);
    expect(portalsForProduct('oxide')).toHaveLength(6);
    expect(portalsForProduct('nyx')).toHaveLength(3);
    expect(portalsForProduct('privacycash')).toHaveLength(2);
    expect(portalsForProduct('all')).toHaveLength(13);
  });

  it('keeps portal ids unique', () => {
    const ids = ALL_PORTALS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('does not list indexed products as planned', () => {
    const planned = PLANNED_PRODUCTS.map((p) => p.product);
    expect(planned).not.toContain('Nyx');
    expect(planned).not.toContain('Shield');
    expect(planned).not.toContain('Oxide');
  });
});
