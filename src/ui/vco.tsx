import React, { Component } from 'react';
import {
  Card,
  Button,
  Col,
  Row,
  ToggleButtonGroup,
  ToggleButton
} from 'react-bootstrap';
import Knob from 'react-canvas-knob';
import { OscillatorConfig } from '../audio/synth-config';

export interface VcoComponentProps {
  /** Which oscillator section this panel controls (0..2). */
  index: number;
  config: OscillatorConfig;
  onChange: (index: number, patch: Partial<OscillatorConfig>) => void;
}
export class VcoComponent extends Component<VcoComponentProps, any> {
  render() {
    const { index, config, onChange } = this.props;
    return (
      <Card className="text-center">
        <Card.Header>
          VCO {index + 1}
          <Button
            active={config.lfoMod}
            variant="outline-secondary"
            className="float-right"
            size="sm"
            onClick={() => {
              onChange(index, { lfoMod: !config.lfoMod });
              this.forceUpdate();
            }}
          >
            lfo
          </Button>
        </Card.Header>
        <Card.Body>
          <Col>
            <Row className="justify-content-center mb-3">
              <ToggleButtonGroup
                onChange={value => {
                  onChange(index, { type: value as OscillatorType });
                  this.forceUpdate();
                }}
                type="radio"
                name={`waveform-${index}`}
                value={config.type}
                size="sm"
              >
                <ToggleButton value="sawtooth" variant="outline-secondary">
                  saw
                </ToggleButton>
                <ToggleButton value="square" variant="outline-secondary">
                  sq
                </ToggleButton>
                <ToggleButton value="triangle" variant="outline-secondary">
                  tri
                </ToggleButton>
              </ToggleButtonGroup>
            </Row>
            <Knob
              min={1}
              max={7}
              value={config.octave}
              angleOffset={-125}
              angleArc={250}
              width={80}
              height={80}
              onChange={value => {
                onChange(index, { octave: value });
                this.forceUpdate();
              }}
            />
            <p>Octave</p>
            <Knob
              min={-500}
              max={500}
              value={config.detune}
              angleOffset={-125}
              angleArc={250}
              width={80}
              height={80}
              onChange={value => {
                onChange(index, { detune: value });
                this.forceUpdate();
              }}
            />
            <p>Detune</p>
            <Knob
              min={0}
              max={100}
              value={Math.round(config.gain * 100)}
              angleOffset={-125}
              angleArc={250}
              width={80}
              height={80}
              onChange={value => {
                onChange(index, { gain: value / 100 });
                this.forceUpdate();
              }}
            />
            <p>Volume</p>
          </Col>
        </Card.Body>
      </Card>
    );
  }
}
