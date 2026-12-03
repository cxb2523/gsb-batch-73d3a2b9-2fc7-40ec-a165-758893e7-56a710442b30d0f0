import React from 'react';
import ReactDOM from 'react-dom';
import { Keyboard } from './keyboard.component';

describe('Keyboard mouse component', () => {
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    ReactDOM.unmountComponentAtNode(container);
    if (container.parentNode) {
      container.parentNode.removeChild(container);
    }
  });

  test('renders all 13 keys in note order', () => {
    ReactDOM.render(
      <Keyboard keyDown={() => undefined} keyUp={() => undefined} />,
      container
    );
    const keys = container.querySelectorAll('.keyboard');
    expect(keys.length).toBe(13);
    expect(keys[0].textContent).toBe('C');
    expect(keys[12].textContent).toBe('/');
  });

  test('mouse down/up on a key reports that exact note (not hard-coded 0)', () => {
    const downs: number[] = [];
    const ups: number[] = [];
    ReactDOM.render(
      <Keyboard
        keyDown={note => downs.push(note)}
        keyUp={note => ups.push(note)}
      />,
      container
    );

    const keys = container.querySelectorAll<HTMLElement>('.keyboard');
    // The N key is index 5 -> note 5; the L key is index 10 -> note 10.
    keys[5].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    keys[5].dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    keys[10].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    keys[10].dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

    expect(downs).toEqual([5, 10]);
    expect(ups).toEqual([5, 10]);
  });
});
