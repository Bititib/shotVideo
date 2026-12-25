import { describe, expect, it } from 'vitest';
import { cardViewport, composerPosition, focusForComposer, nextNode, referencePosition, selectionOverlay, selectionToolbarTop, studioNode } from '../client/src/canvas/studioLayout';
import type { CanvasNode, View } from '../client/src/canvas/model';

const oldVideo: CanvasNode = {
  id: 'saved-video', kind: 'video', title: '镜头 01', text: '海边的列车',
  x: -350, y: 137, width: 300, height: 270, src: '/uploads/old.mp4',
  versions: [{ id: 'v1', src: '/uploads/old.mp4', prompt: '原提示词', createdAt: 1, contentId: 987 }],
  job: { status: 'running', message: '正在生成', contentId: 988, requestId: 'request-for-new-version', progress: 32 },
  settings: { resolution: '720p', seconds: 5 },
};
const offscreen = { x: -1800, y: 750, zoom: 2.5 };

describe('overview culling', () => {
  it.each([.15, .2, .34])('rounds outwards at zoom %s without clipping a visible card', zoom => {
    for (const size of [{width:390,height:844}, {width:1440,height:900}]) {
      for (const x of [-10000.4, -72, 0, 20, 5599]) {
        const view = {x, y:-x, zoom};
        const b = cardViewport(view, size, true);
        expect(b.left * zoom + x).toBeLessThanOrEqual(-31);
        expect(b.top * zoom - x).toBeLessThanOrEqual(-31);
        expect(b.right * zoom + x).toBeGreaterThanOrEqual(size.width + 31);
        expect(b.bottom * zoom - x).toBeGreaterThanOrEqual(size.height + 31);
      }
    }
  });
  it('reuses the same extents for a short overview pan while leaving ordinary overscan unchanged', () => {
    const size = {width:1440,height:900};
    const view = {x:0,y:0,zoom:.15};
    expect(cardViewport(view, size, true)).toEqual(cardViewport({...view,x:2}, size, true));
    expect(cardViewport({...view,zoom:1}, size, false)).toEqual({left:-128,top:-128,right:1568,bottom:1028});
  });
});

describe('multi-selection outline', () => {
  const a = studioNode('text', {x: 0, y: 0});
  const b = { ...a, x: a.width + 50 };
  const c = { ...a, x: b.x + b.width + 50 };
  const visible = { x: a.x, y: a.y, width: b.x + b.width, height: b.height };
  it.each([.15, .5, .87, 1, 2.5])('keeps the plus clear of neighbouring storyboard ports at %sx', zoom => {
    const view = { x: 73, y: 117, zoom };
    const { frame, handle } = selectionOverlay(visible, [a, b, c], view, false, false);
    const x = frame.left + handle.left, y = frame.top + handle.top;
    for (const portX of [b.x + b.width, c.x]) {
      expect(Math.hypot(x - (view.x + portX * zoom), y - (view.y + b.height * zoom / 2))).toBeGreaterThanOrEqual(18 + 7 * zoom);
    }
    expect(x).toBeGreaterThan(view.x + visible.width * zoom);
    expect(handle.top).toBeGreaterThan(0);
    expect(handle.top).toBeLessThan(frame.height);
  });
});

describe('desktop node and section toolbars', () => {
  it.each([.15, .5, 1, 1.15, 2.5])('does not cover the name when the top row is selected at %sx', zoom => {
    const view = { x: 0, y: 118, zoom };
    const top = selectionToolbarTop({ y: 0, height: 228 }, view, 850);
    expect(top).toBeGreaterThan(view.y);
    expect(top + 50).toBeLessThan(850 - 80);
  });
  it('leaves enough space for the title and candidate picker when there is room above', () => {
    const view = { x: 0, y: 0, zoom: 1 };
    const top = selectionToolbarTop({ y: 360, height: 270 }, view, 850, 136);
    expect(top).toBeGreaterThanOrEqual(84);
    expect(top + 50).toBeLessThan(360 - 34 - 136);
  });
});

function screenBounds(node: CanvasNode, view: View) {
  const top = node.y * view.zoom + view.y;
  const left = node.x * view.zoom + view.x;
  return { left, top, right: left + node.width * view.zoom, bottom: top + node.height * view.zoom };
}

describe('canvas studio node placement', () => {
  it('applies presentation defaults only to new nodes and carries over the supplied prompt', () => {
    const at = { x: -37, y: 29 };
    expect(studioNode('video', at, '新镜头')).toMatchObject({ ...at, width: 416, height: 234, text: '新镜头' });
    expect(studioNode('image', at)).toMatchObject({ ...at, width: 288, height: 192 });
    expect(studioNode('text', at, '想法')).toMatchObject({ ...at, width: 300, height: 228, text: '想法' });
    expect(studioNode('audio', at)).toMatchObject({ ...at, width: 300, height: 180 });
  });

  it('places the next step below the source on phones and to its right on desktops', () => {
    const phone = nextNode(oldVideo, 'image', true);
    expect(phone.x + phone.width / 2).toBe(oldVideo.x + oldVideo.width / 2);
    expect(phone.y).toBeGreaterThan(oldVideo.y + oldVideo.height);
    const desktop = nextNode(oldVideo, 'image', false);
    expect(desktop.x).toBeGreaterThan(oldVideo.x + oldVideo.width);
    expect(desktop.y).toBe(oldVideo.y);
  });

  it('pairs references above a phone node and stacks them to the left on a desktop', () => {
    const image = studioNode('image', { x: 0, y: 0 });
    const video = studioNode('video', { x: 0, y: 0 });
    const left = referencePosition(oldVideo, image, 0, true);
    const right = referencePosition(oldVideo, video, 1, true);
    const above = referencePosition(oldVideo, image, 2, true);
    expect(left.x + image.width).toBeLessThan(oldVideo.x + oldVideo.width / 2);
    expect(right.x).toBeGreaterThan(oldVideo.x + oldVideo.width / 2);
    expect(left.y + image.height).toBe(right.y + video.height);
    expect(right.y + video.height).toBeLessThan(oldVideo.y);
    expect(above.y + image.height).toBeLessThan(left.y);
    const first = referencePosition(oldVideo, image, 0, false);
    const second = referencePosition(oldVideo, video, 1, false);
    expect(first.x + image.width).toBeLessThan(oldVideo.x);
    expect(second.x + video.width).toBe(first.x + image.width);
    expect(second.y).toBeGreaterThan(first.y + image.height);
  });

  it.each([false, true])('keeps resized references from overlapping existing rows (phone=%s)', phone => {
    const media = { ...oldVideo, height: 500 };
    const existing = { ...media, id: 'first', ...referencePosition(oldVideo, media, 0, phone) };
    const adjacent = { ...existing, id: 'second', y: existing.y + (phone ? -600 : 600) };
    const saved = [adjacent, existing];
    const next = referencePosition(oldVideo, media, phone ? 2 : 1, phone, saved);
    if (phone) expect(next.y + media.height).toBeLessThan(adjacent.y);
    else expect(next.y).toBeGreaterThan(adjacent.y + adjacent.height);
    expect(saved.map(n => n.id)).toEqual(['second', 'first']);
  });
});

describe('canvas studio composer placement', () => {
  it('keeps a standalone composer centered and clamps it to the workspace while panning', () => {
    const size = { width: 1440, height: 900 };
    const panel = composerPosition(size, false, false, undefined, offscreen, 320);
    expect(panel.width).toBe(808);
    expect(panel.left + panel.width / 2).toBe(size.width / 2);
    expect(panel.top + 320).toBeLessThan(size.height);
    const left = composerPosition(size, false, false, oldVideo, offscreen, 320);
    expect(left.left).toBe(92);
    expect(left.top + 320).toBe(size.height - 20);
    const right = composerPosition(size, true, false, oldVideo, { x: 3500, y: -1500, zoom: .5 }, 320);
    expect(right.left + right.width).toBe(size.width - 24);
    expect(right.top).toBeGreaterThanOrEqual(84);
  });

  it('does not rewrite saved geometry, jobs or version history when moving between screens', () => {
    const node = structuredClone(oldVideo);
    const originalView = { ...offscreen };
    let view = originalView;
    for (const phone of [false, true, false]) {
      const size = phone ? { width: 390, height: 844 } : { width: 1280, height: 720 };
      view = focusForComposer(size, false, phone, node, view, 340);
      composerPosition(size, false, phone, node, view, 340);
      const next = nextNode(node, 'video', phone);
      expect(next.id).not.toBe(node.id);
      expect(next.job).toBeUndefined();
      expect(next.versions).toBeUndefined();
      expect(next.src).toBeUndefined();
    }
    expect(node).toStrictEqual(oldVideo);
    expect(originalView).toEqual(offscreen);
  });

  it.each([
    { width: 320, height: 568, editor: 316, library: false },
    { width: 390, height: 844, editor: 400, library: true },
    { width: 430, height: 932, editor: 380, library: false },
    { width: 1024, height: 768, editor: 350, library: true },
    { width: 1440, height: 900, editor: 320, library: false },
  ])('keeps an offscreen video and its footer visible at $width × $height', size => {
    const { library, editor, width, height } = size;
    const phone = width < 768;
    const view = focusForComposer(size, library, phone, oldVideo, offscreen, editor);
    const node = screenBounds(oldVideo, view);
    const panel = composerPosition(size, library, phone, oldVideo, view, editor);
    const left = phone ? 0 : library ? 412 : 92;
    expect(view.zoom).toBeGreaterThanOrEqual(.15);
    expect(view.zoom).toBeLessThanOrEqual(offscreen.zoom);
    expect(node.left).toBeGreaterThanOrEqual(phone ? 24 : left);
    expect(node.right).toBeLessThanOrEqual(width - 24);
    expect(node.top).toBeGreaterThanOrEqual((phone ? 98 : 116) - .001);
    expect(panel.left).toBeGreaterThanOrEqual(left);
    expect(panel.left + panel.width).toBeLessThanOrEqual(width - (phone ? 0 : 24));
    if (phone) expect(panel.width).toBe(width);
    else expect(panel.top + editor).toBeLessThanOrEqual(height - 20);
    const footerBottom = node.bottom + 36 * view.zoom;
    expect(footerBottom).toBeLessThan(phone ? height - editor : panel.top);
  });

  it('uses the wider of the old node and composer to avoid the open desktop library', () => {
    const size = { width: 1440, height: 900 };
    const wide = { ...oldVideo, width: 1000, height: 200 };
    const view = focusForComposer(size, true, false, wide, offscreen, 320, true);
    expect(view.zoom).toBe(1);
    expect(screenBounds(wide, view).left).toBeGreaterThanOrEqual(412);
    expect(screenBounds(wide, view).right).toBeLessThanOrEqual(size.width - 24);
  });

  it('retains an already visible viewport and only zooms in on explicit focus', () => {
    const size = { width: 1440, height: 900 };
    const initial = { x: 820, y: 175, zoom: .5 };
    expect(focusForComposer(size, false, false, oldVideo, initial, 320)).toBe(initial);
    const focused = focusForComposer(size, false, false, oldVideo, initial, 320, true);
    expect(focused.zoom).toBe(1);
    const box = screenBounds(oldVideo, focused);
    expect((box.left + box.right) / 2).toBe(size.width / 2);
  });
});
