import React, { Component } from 'react';
import { Card } from 'react-bootstrap';
import './keyboard.component.css';

export interface KeyEvent {
  (number): void;
}
export interface KeyboardProps {
  keyDown: KeyEvent;
  keyUp: KeyEvent;
}

interface KeyDefinition {
  note: number;
  label: string;
  kind: 'white-key' | 'black-key';
}

// The on-screen keyboard uses the same note numbering as PhysicalKeyboard.
const KEYS: KeyDefinition[] = [
  { note: 0, label: 'C', kind: 'white-key' },
  { note: 1, label: 'F', kind: 'black-key' },
  { note: 2, label: 'V', kind: 'white-key' },
  { note: 3, label: 'G', kind: 'black-key' },
  { note: 4, label: 'B', kind: 'white-key' },
  { note: 5, label: 'N', kind: 'white-key' },
  { note: 6, label: 'J', kind: 'black-key' },
  { note: 7, label: 'M', kind: 'white-key' },
  { note: 8, label: 'K', kind: 'black-key' },
  { note: 9, label: ',', kind: 'white-key' },
  { note: 10, label: 'L', kind: 'black-key' },
  { note: 11, label: '.', kind: 'white-key' },
  { note: 12, label: '/', kind: 'white-key' }
];

export class Keyboard extends Component<KeyboardProps, any> {
  constructor(props: KeyboardProps) {
    super(props);
  }

  render() {
    return (
      <Card>
        <Card.Header>Keys</Card.Header>
        <Card.Body>
          {KEYS.map(key => (
            <div
              key={key.note}
              onMouseDown={event => {
                // Prevent text selection / focus steal on rapid presses.
                event.preventDefault();
                this.props.keyDown(key.note);
              }}
              onMouseUp={() => this.props.keyUp(key.note)}
              // If the pointer leaves the key while the button is held
              // (e.g. drag off), release this exact note so no voice sticks.
              onMouseLeave={event => {
                if (event.buttons === 1) {
                  this.props.keyUp(key.note);
                }
              }}
              className={`keyboard ${key.kind}`}
              role="button"
              aria-label={`key ${key.label}`}
            >
              {key.label}
            </div>
          ))}
        </Card.Body>
      </Card>
    );
  }
}
