import { describe, expect, it } from 'vitest';
import { constrainPrototypeDrag, parsePrototypeLayout, prototypeLayoutDefaults, resolvePrototypeWidths } from './usePrototypeLayout';

describe('prototype three-column sizing', () => {
  it('preserves all four independent collapse combinations', () => {
    for (const leftCollapsed of [false, true]) {
      for (const rightCollapsed of [false, true]) {
        expect(resolvePrototypeWidths(1920, { ...prototypeLayoutDefaults, leftCollapsed, rightCollapsed })).toEqual({
          leftWidth: leftCollapsed ? 56 : 208,
          rightWidth: rightCollapsed ? 48 : 420,
        });
      }
    }
  });

  it('temporarily limits the opposite side when reopening a column without erasing preferences', () => {
    const saved = { leftWidth: 280, rightWidth: 624, leftCollapsed: false, rightCollapsed: false };
    const widths = resolvePrototypeWidths(1200, saved, 'left');
    expect(widths).toEqual({ leftWidth: 280, rightWidth: 400 });
    expect(1200 - widths.leftWidth - widths.rightWidth).toBe(520);
    expect(saved.rightWidth).toBe(624);
    expect(resolvePrototypeWidths(1920, saved)).toEqual({ leftWidth: 280, rightWidth: 624 });
  });

  it('keeps both minimum widths when the restored right column requests too much space', () => {
    const saved = { leftWidth: 280, rightWidth: 640, leftCollapsed: false, rightCollapsed: false };
    expect(resolvePrototypeWidths(1200, saved, 'right')).toEqual({ leftWidth: 180, rightWidth: 500 });
  });

  it('reserves the opposite current width during a drag, including reversed right-handle movement', () => {
    expect(constrainPrototypeDrag('right', 900, 1200, 208)).toBe(472);
    expect(constrainPrototypeDrag('left', 900, 1200, 472)).toBe(208);
    expect(constrainPrototypeDrag('right', 100, 1920, 208)).toBe(360);
  });

  it('handles temporary mobile assistant visibility without changing saved collapse state', () => {
    const saved = { ...prototypeLayoutDefaults, rightCollapsed: true };
    expect(resolvePrototypeWidths(1366, saved, 'right', true).rightWidth).toBe(420);
    expect(saved.rightCollapsed).toBe(true);
    expect(resolvePrototypeWidths(1366, saved).rightWidth).toBe(48);
  });

  it('does not allow malformed or unrelated persisted values into layout state', () => {
    expect(parsePrototypeLayout(null)).toEqual(prototypeLayoutDefaults);
    expect(parsePrototypeLayout({ leftWidth: NaN, rightWidth: '600', leftCollapsed: 'true', messages: ['private'] })).toEqual(prototypeLayoutDefaults);
    expect(parsePrototypeLayout({ leftWidth: -10, rightWidth: 5000, rightCollapsed: true })).toEqual({
      leftWidth: 180, rightWidth: 640, leftCollapsed: false, rightCollapsed: true,
    });
  });

  it('keeps a valid desktop sizing snapshot while mobile presentation uses its own overlays', () => {
    expect(resolvePrototypeWidths(390, { ...prototypeLayoutDefaults, leftWidth: 280, rightWidth: 640 })).toEqual({ leftWidth: 280, rightWidth: 400 });
  });
});
