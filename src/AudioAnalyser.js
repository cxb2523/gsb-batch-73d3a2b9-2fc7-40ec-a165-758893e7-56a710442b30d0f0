import React, { Component } from 'react';
import AudioVisualiser from './AudioVisualiser';

class AudioAnalyser extends Component {
  constructor(props) {
    super(props);
    this.state = { audioData: new Uint8Array(0) };
    this.tick = this.tick.bind(this);
  }

  componentDidMount() {
    this.audioContext = new (window.AudioContext ||
      window.webkitAudioContext)();
    this.analyser = this.audioContext.createAnalyser();
    this.dataArray = new Uint8Array(this.analyser.frequencyBinCount);
    this.connectSource(this.props.audio);
    this.rafId = requestAnimationFrame(this.tick);
  }

  componentDidUpdate(prevProps) {
    if (prevProps.audio !== this.props.audio) {
      // The stream was replaced: drop the old connection and rebuild
      // the source from the new stream so we never read a stale one.
      this.connectSource(this.props.audio);
    }
  }

  connectSource(audio) {
    if (this.source) {
      this.source.disconnect();
    }
    this.source = this.audioContext.createMediaStreamSource(audio);
    this.source.connect(this.analyser);
  }

  tick() {
    this.analyser.getByteTimeDomainData(this.dataArray);
    this.setState({ audioData: this.dataArray });
    this.rafId = requestAnimationFrame(this.tick);
  }

  componentWillUnmount() {
    cancelAnimationFrame(this.rafId);
    this.analyser.disconnect();
    this.source.disconnect();
    // Release the AudioContext we created so repeated start/stop
    // cycles do not accumulate audio contexts.
    this.audioContext.close();
  }

  render() {
    return <AudioVisualiser audioData={this.state.audioData} />;
  }
}

export default AudioAnalyser;
