import React, { Component } from 'react';
import {
  Card,
  Row,
  Col,
  ToggleButtonGroup,
  ToggleButton
} from 'react-bootstrap';
import Knob from 'react-canvas-knob';
import { ModType } from '../audio/mod-type';
import { FilterConfig } from '../audio/synth-config';

export interface FilterComponentProps {
  config: FilterConfig;
  onPatch: (mode: ModType) => void;
  onChange: (patch: Partial<FilterConfig>) => void;
}

export class FilterComponent extends Component<FilterComponentProps, any> {
  constructor(props: FilterComponentProps) {
    super(props);
  }

  render() {
    const { config, onPatch, onChange } = this.props;
    return (
      <Card>
        <Card.Header>
          Filter
          <ToggleButtonGroup
            name="filterMod"
            type="radio"
            value={config.patch}
            className="float-right"
            size="sm"
            onChange={value => {
              onPatch(value as ModType);
              this.forceUpdate();
            }}
          >
            <ToggleButton value={ModType.none} variant="outline-secondary">
              fixed
            </ToggleButton>
            <ToggleButton value={ModType.eg} variant="outline-secondary">
              eg
            </ToggleButton>
            <ToggleButton value={ModType.lfo} variant="outline-secondary">
              lfo
            </ToggleButton>
          </ToggleButtonGroup>
        </Card.Header>
        <Card.Body>
          <Row>
            <Col className="text-center">
              <Knob
                max={12000}
                value={config.cutoff}
                min={0}
                step={0.1}
                angleOffset={-125}
                angleArc={250}
                width={80}
                height={80}
                onChange={value => {
                  onChange({ cutoff: value });
                  this.forceUpdate();
                }}
              />
              <p>Cutoff</p>
            </Col>
            <Col className="text-center">
              <Knob
                min={0}
                max={50}
                value={config.peak}
                angleOffset={-125}
                angleArc={250}
                width={80}
                height={80}
                onChange={value => {
                  onChange({ peak: value });
                  this.forceUpdate();
                }}
              />
              <p>Peak</p>
            </Col>
          </Row>
        </Card.Body>
      </Card>
    );
  }
}
