import React, { Component } from 'react';
import { Row, Col, Card, Container } from 'react-bootstrap';
import { VcoComponent } from './vco';
import { FilterComponent } from './filter.component';
import { LfoComponent } from './lfo.component';
import { AdsrComponent } from './adsr.component';
import { Keyboard } from './keyboard.component';
import { SynthoEngine } from '../audio/engine';
import { FrequencyMap } from '../audio/frequency-map';
import { ModType } from '../audio/mod-type';
import { PhysicalKeyboard } from './physical-keyboard';

interface SynthUIProps {
  engine: SynthoEngine;
  frequencyMap: FrequencyMap;
}

export class SynthUI extends Component<SynthUIProps, any> {
  physicalKeyboard: PhysicalKeyboard;
  state: { ampPatch: ModType };

  constructor(props: SynthUIProps) {
    super(props);
    this.state = { ampPatch: ModType.gate };
    // Both the on-screen Keyboard and the PhysicalKeyboard route their
    // per-key events through the engine's single VoiceManager allocation
    // logic. The physical scanner/priority machinery stays inside
    // PhysicalKeyboard and only emits the per-note callbacks.
    this.physicalKeyboard = new PhysicalKeyboard({
      noteOn: note => this.keyDown(note),
      noteOff: note => this.keyUp(note)
    });
  }

  componentWillUnmount() {
    this.physicalKeyboard.destroy();
  }

  /** Shared key-press entry point for mouse and physical keyboards. */
  keyDown(note: number) {
    this.props.engine.noteOn(note, this.props.frequencyMap);
  }

  /** Shared key-release entry point for mouse and physical keyboards. */
  keyUp(note: number) {
    this.props.engine.noteOff(note);
  }

  render() {
    const { engine } = this.props;
    return (
      <Container>
        <Row className="mb-2">
          <Col md={12}>
            <Card>
              <Card.Header>
                <h1>
                  Syntho <small>React/Web Audio Synth</small>
                </h1>
              </Card.Header>
            </Card>
          </Col>
        </Row>
        <Row>
          <Col md={2}>
            <VcoComponent
              index={0}
              config={engine.oscillatorConfigs[0]}
              onChange={(index, patch) =>
                engine.updateOscillator(index, patch, this.props.frequencyMap)
              }
            />
          </Col>
          <Col md={2}>
            <VcoComponent
              index={1}
              config={engine.oscillatorConfigs[1]}
              onChange={(index, patch) =>
                engine.updateOscillator(index, patch, this.props.frequencyMap)
              }
            />
          </Col>
          <Col md={2}>
            <VcoComponent
              index={2}
              config={engine.oscillatorConfigs[2]}
              onChange={(index, patch) =>
                engine.updateOscillator(index, patch, this.props.frequencyMap)
              }
            />
          </Col>
          <Col className="d-flex flex-column justify-content-between">
            <Row>
              <Col md={6}>
                <FilterComponent
                  config={engine.filterConfig}
                  onPatch={(mode: ModType) => engine.patchFilter(mode)}
                  onChange={patch => engine.updateFilter(patch)}
                />
              </Col>
              <Col md={6}>
                <LfoComponent lfo={engine.lfo} />
              </Col>
            </Row>
            <Row>
              <Col md={12}>
                <AdsrComponent
                  envelope={engine.envelopeConfig}
                  ampPatch={this.state.ampPatch}
                  onEnvelopeChange={patch => engine.updateEnvelope(patch)}
                  onAmpPatch={(mode: ModType) => {
                    engine.patchVca(mode);
                    this.setState({ ampPatch: mode });
                  }}
                />
              </Col>
            </Row>
          </Col>
        </Row>
        <Row className="mt-2">
          <Col md={12}>
            <Keyboard
              keyDown={(note: number) => this.keyDown(note)}
              keyUp={(note: number) => this.keyUp(note)}
            />
          </Col>
        </Row>
      </Container>
    );
  }
}
