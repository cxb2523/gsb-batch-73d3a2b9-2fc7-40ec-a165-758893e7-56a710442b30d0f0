import React, { Component } from 'react';
import {
  Card,
  Col,
  Row,
  ToggleButtonGroup,
  ToggleButton
} from 'react-bootstrap';
import Knob from 'react-canvas-knob';
import { ModType } from '../audio/mod-type';
import { EnvelopeConfig } from '../audio/synth-config';

export interface AdsrComponentProps {
  envelope: EnvelopeConfig;
  ampPatch: ModType;
  onEnvelopeChange: (patch: Partial<EnvelopeConfig>) => void;
  onAmpPatch: (mode: ModType) => void;
}

export class AdsrComponent extends Component<AdsrComponentProps, any> {
  render() {
    const { envelope, ampPatch, onEnvelopeChange, onAmpPatch } = this.props;
    return (
      <Card>
        <Card.Header>
          EG
          <div className="float-right">
            AMP:
            <ToggleButtonGroup
              name="amp setting"
              type="radio"
              value={ampPatch}
              className="ml-2"
              size="sm"
              onChange={value => {
                onAmpPatch(value as ModType);
                this.forceUpdate();
              }}
            >
              <ToggleButton value={ModType.gate} variant="outline-secondary">
                gate
              </ToggleButton>
              <ToggleButton value={ModType.eg} variant="outline-secondary">
                eg
              </ToggleButton>
            </ToggleButtonGroup>
          </div>
        </Card.Header>
        <Card.Body>
          <Row>
            <Col className="text-center">
              <Knob
                max={4000}
                value={envelope.attack}
                min={0}
                step={0.1}
                angleOffset={-125}
                angleArc={250}
                width={80}
                height={80}
                onChange={value => {
                  onEnvelopeChange({ attack: value });
                  this.forceUpdate();
                }}
              />
              <p>Attack</p>
            </Col>
            <Col className="text-center">
              <Knob
                max={4000}
                value={envelope.decay}
                min={0}
                step={0.1}
                angleOffset={-125}
                angleArc={250}
                width={80}
                height={80}
                onChange={value => {
                  onEnvelopeChange({ decay: value });
                  this.forceUpdate();
                }}
              />
              <p>Decay</p>
            </Col>
            <Col className="text-center">
              <Knob
                max={1000}
                value={envelope.sustain * 1000}
                min={0}
                step={0.1}
                angleOffset={-125}
                angleArc={250}
                width={80}
                height={80}
                onChange={value => {
                  onEnvelopeChange({ sustain: value / 1000 });
                  this.forceUpdate();
                }}
              />
              <p>Sustain</p>
            </Col>
            <Col className="text-center">
              <Knob
                max={4000}
                value={envelope.release}
                min={0}
                step={0.1}
                angleOffset={-125}
                angleArc={250}
                width={80}
                height={80}
                onChange={value => {
                  onEnvelopeChange({ release: value });
                  this.forceUpdate();
                }}
              />
              <p>Release</p>
            </Col>
          </Row>
        </Card.Body>
      </Card>
    );
  }
}
