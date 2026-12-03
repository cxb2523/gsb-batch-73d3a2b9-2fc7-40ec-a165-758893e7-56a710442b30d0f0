import React, { Component } from 'react';
import AudioAnalyser from './AudioAnalyser';

class App extends Component {
  constructor(props) {
    super(props);
    this.state = {
      audio: null,
      requesting: false
    };
    this.toggleMicrophone = this.toggleMicrophone.bind(this);
    this._isMounted = false;
    this._requesting = false;
    this._requestCancelled = false;
  }

  componentDidMount() {
    this._isMounted = true;
  }

  componentWillUnmount() {
    this._isMounted = false;
    // Cancel any in-flight request and release any active stream.
    this._requestCancelled = true;
    if (this.state.audio) {
      this.state.audio.getTracks().forEach(track => track.stop());
    }
  }

  async getMicrophone() {
    if (this._requesting) {
      // A request is already in flight; never ask for the device twice.
      return;
    }
    this._requesting = true;
    this._requestCancelled = false;
    this.setState({ requesting: true });
    try {
      const audio = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: false
      });
      if (!this._isMounted || this._requestCancelled) {
        // The user cancelled or the app was unmounted while the request
        // was pending: release the freshly acquired tracks immediately
        // and do not write anything into state.
        audio.getTracks().forEach(track => track.stop());
        return;
      }
      this.setState({ audio });
    } finally {
      this._requesting = false;
      if (this._isMounted) {
        this.setState({ requesting: false });
      }
    }
  }

  stopMicrophone() {
    // If a request is still in flight, mark it cancelled so its late
    // result is discarded and its tracks are stopped instead of stored.
    this._requestCancelled = true;
    if (this.state.audio) {
      this.state.audio.getTracks().forEach(track => track.stop());
    }
    if (this._isMounted) {
      this.setState({ audio: null });
    }
  }

  toggleMicrophone() {
    if (this.state.audio) {
      this.stopMicrophone();
    } else {
      this.getMicrophone();
    }
  }

  render() {
    const { audio, requesting } = this.state;
    let label = 'Get microphone input';
    if (requesting) {
      label = 'Requesting microphone...';
    } else if (audio) {
      label = 'Stop microphone';
    }
    return (
      <div className="App">
        <div className="controls">
          <button onClick={this.toggleMicrophone} disabled={requesting}>
            {label}
          </button>
        </div>
        {audio ? <AudioAnalyser audio={audio} /> : ''}
      </div>
    );
  }
}

export default App;
