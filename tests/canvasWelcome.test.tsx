// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CanvasWelcome from '../client/src/canvas/CanvasWelcome';

afterEach(cleanup);

describe.each([{ phone: false }, { phone: true }])('canvas welcome (phone=$phone)', ({ phone }) => {
  function mount(importing = false) {
    const actions = { onCreate: vi.fn(), onImport: vi.fn(), onTemplate: vi.fn() };
    const stage = { onPointerDown: vi.fn(), onDoubleClick: vi.fn(), onDrop: vi.fn() };
    render(<div {...stage}><CanvasWelcome {...actions} phone={phone} importing={importing} /></div>);
    return { ...actions, stage };
  }

  it('starts the selected kind, keeps the text shortcut and passes file drops to the canvas', () => {
    const { onCreate, onImport, onTemplate, stage } = mount();
    expect(Boolean(screen.queryByText(/双击空白处/))).toBe(!phone);
    for (const name of ['生成图片', '生成视频', '记下一个想法', '导入素材']) {
      const action = screen.getByRole('button', { name });
      fireEvent.pointerDown(action);
      fireEvent.click(action);
      fireEvent.doubleClick(action);
    }
    expect(onCreate.mock.calls).toEqual([['image'], ['video'], ['text']]);
    expect(onImport).toHaveBeenCalledOnce();
    expect(onTemplate).not.toHaveBeenCalled();
    expect(stage.onPointerDown).not.toHaveBeenCalled();
    expect(stage.onDoubleClick).not.toHaveBeenCalled();
    fireEvent.drop(screen.getByRole('heading', { name: '从模板开始' }));
    expect(stage.onDrop).toHaveBeenCalledOnce();
  });

  it('selects the same editable templates on either layout without starting generation or uploading', () => {
    const { onCreate, onImport, onTemplate } = mount();
    for (const [name, id] of [['短片分镜', 'story'], ['产品视觉', 'product'], ['灵感情绪板', 'mood']]) {
      const card = screen.getByRole('button', { name: new RegExp(name) });
      expect(card.querySelector('img')?.getAttribute('src')).toBe(`/brand/canvas-${id}.webp`);
      fireEvent.click(card);
      expect(onTemplate).toHaveBeenLastCalledWith(id);
    }
    expect(onTemplate).toHaveBeenCalledTimes(3);
    expect(onCreate).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it('blocks a second import while the first is pending', () => {
    const { onImport } = mount(true);
    const button = screen.getByRole('button', { name: /导入中/ });
    expect(button.hasAttribute('disabled')).toBe(true);
    fireEvent.click(button);
    expect(onImport).not.toHaveBeenCalled();
  });
});
