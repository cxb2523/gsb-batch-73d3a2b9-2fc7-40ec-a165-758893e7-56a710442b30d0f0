import React from 'react';
import { VideoInfo, PlayerState } from '../../types';
import { parseDuration, computeDelay, formatDelay } from '../../utils';
import { VideoPicker } from '../VideoPicker/VideoPicker';
import './Viewer.css';

interface ViewerProps {
  id: number;
  clientId: string;
  accessToken: string;
  state?: PlayerState;
  setVideoInfo: (id: number, info: VideoInfo | undefined) => void;
  setPlayerReady: () => void;
  onChange: (id: number, playerState: PlayerState) => void;
  width: number;
}

interface ViewerState {
  delay: number;
  video?: number;
  videoDate?: Date;
  videoDuration?: number;
}

export class Viewer extends React.PureComponent<ViewerProps, ViewerState> {
  player?: Twitch.Player;
  delayRef?: React.RefObject<HTMLInputElement | null>;
  startTimer?: number;
  // Event constant captured at subscription time so teardown does not depend
  // on the Twitch global still being present.
  playingEvent?: TwitchEvent;
  // Bumped every time the selected video changes or the component unmounts;
  // asynchronous responses carrying an older id must never be applied.
  requestId = 0;
  mounted = false;

  constructor(props: ViewerProps) {
    super(props);
    this.state = this.initialState();
    this.player = undefined;
    this.delayRef = React.createRef();
    this.handleVideoPicked = this.handleVideoPicked.bind(this);
    this.handleDelayChange = this.handleDelayChange.bind(this);
    this.reset = this.reset.bind(this);
    this.startedPlaying = this.startedPlaying.bind(this);
  }

  initialState() {
    return {
      delay: 0,
    };
  }

  componentDidMount() {
    this.mounted = true;
  }

  componentDidUpdate(prevProps: ViewerProps, prevState: ViewerState) {
    // Clear previous timer
    if (this.startTimer !== undefined) {
      window.clearTimeout(this.startTimer);
    }
    this.startTimer = undefined;

    if (
      this.props.state &&
      (this.props.state !== prevProps.state ||
        this.state.delay !== prevState.delay) &&
      this.player &&
      this.state.videoDate &&
      this.state.videoDuration
    ) {
      if (this.props.state.state === 'paused') {
        this.player.pause();
        this.player.seek(
          (this.props.state.position.getTime() -
            this.state.videoDate.getTime()) /
            1000.0 +
            this.state.delay
        );
      } else if (this.props.state.state === 'buffering') {
        this.player.seek(
          (this.props.state.position.getTime() -
            this.state.videoDate.getTime()) /
            1000.0 +
            this.state.delay
        );
        this.player.play();
      } else if (this.props.state.state === 'playing') {
        const seek =
          new Date().getTime() / 1000.0 +
          this.props.state.offset -
          this.state.videoDate.getTime() / 1000.0 +
          this.state.delay;
        if (seek > this.state.videoDuration) {
          // After the end - stop playback
          this.player.pause();
        } else if (seek < 0.0) {
          // Before the beginning - stop and set timer to start later
          this.player.seek(0);
          this.player.pause();
          this.startTimer = window.setTimeout(() => {
            if (this.player && this.mounted) {
              this.player.seek(0);
              this.player.play();
            }
          }, -seek * 1000);
        } else {
          // In range - seek
          this.player.seek(seek);
          this.player.play();
        }
      }
    }
  }

  componentWillUnmount() {
    this.mounted = false;
    // Invalidate any in-flight video information request
    this.requestId++;
    // Stop a pending start timer and detach the player instance
    this.clearStartTimer();
    this.destroyPlayer();
  }

  clearStartTimer() {
    if (this.startTimer !== undefined) {
      window.clearTimeout(this.startTimer);
      this.startTimer = undefined;
    }
  }

  destroyPlayer() {
    if (this.player !== undefined) {
      const player = this.player;
      this.player = undefined;
      if (typeof Twitch !== 'undefined' && this.playingEvent !== undefined) {
        try {
          player.removeEventListener(this.playingEvent, this.startedPlaying);
        } catch (err) {
          console.log('Failed to remove player event listener', err);
        }
      }
      try {
        player.destroy();
      } catch (err) {
        console.log('Failed to destroy player', err);
      }
      this.playingEvent = undefined;
    }
  }

  async handleVideoPicked(video: number) {
    // A new selection supersedes everything in flight: invalidate previous
    // requests, cancel pending timers and tear down the old player.
    const requestId = ++this.requestId;
    this.clearStartTimer();
    this.destroyPlayer();

    this.setState({ video });

    // Get video information from API
    const response = await fetch(
      'https://api.twitch.tv/helix/videos?id=' + video,
      {
        headers: {
          'Client-ID': this.props.clientId,
          Authorization: 'Bearer ' + this.props.accessToken,
        },
      }
    );
    // The user picked another video (or reset) while the request was in
    // flight, or the component was unmounted: discard this response.
    if (!this.mounted || requestId !== this.requestId) {
      return;
    }
    if (response.status === 200) {
      const json = await response.json();
      // Re-check after the second await: another selection may have happened
      // while the body was being read.
      if (!this.mounted || requestId !== this.requestId) {
        return;
      }
      const videoInfo = json.data[0];
      console.log('Got video date: ', videoInfo.created_at);
      const videoDate = new Date(videoInfo.created_at);
      const videoDuration = parseDuration(videoInfo.duration);
      this.setState({
        videoDate,
        videoDuration,
      });
      this.props.setVideoInfo(this.props.id, {
        startDate: videoDate,
        duration: videoDuration,
      });
    }

    // Create player, unless this request has been superseded meanwhile
    if (!this.mounted || requestId !== this.requestId) {
      return;
    }
    if (typeof Twitch === 'undefined') {
      return;
    }
    const player = new Twitch.Player('player' + this.props.id, {
      width: '100%',
      height: '100%',
      video,
      autoplay: false,
    });
    // One last guard before publishing the instance
    if (!this.mounted || requestId !== this.requestId) {
      try {
        player.destroy();
      } catch (err) {
        console.log('Failed to destroy superseded player', err);
      }
      return;
    }
    this.player = player;
    this.playingEvent = Twitch.Player.PLAYING;
    this.player.addEventListener(this.playingEvent, this.startedPlaying);
    console.log('Created player', this.player);
  }

  startedPlaying() {
    if (this.player && this.props.state?.state === 'buffering') {
      // Pause for now, wait for all videos to be ready
      this.player.pause();
      this.props.setPlayerReady();
    }
  }

  handleDelayChange(evt: React.FormEvent) {
    evt.preventDefault();
    if (this.delayRef?.current) {
      const delay = computeDelay(this.delayRef.current.value);

      this.setState({
        delay,
      });
      this.delayRef.current.value = formatDelay(delay);
    }
  }

  reset() {
    // Invalidate in-flight requests, cancel timers and release the player
    this.requestId++;
    this.clearStartTimer();
    this.destroyPlayer();
    this.setState({
      delay: 0,
      video: undefined,
      videoDate: undefined,
      videoDuration: undefined,
    });
    this.props.setVideoInfo(this.props.id, undefined);
  }

  render() {
    if (this.state.video) {
      return (
        <div
          className="viewer"
          style={{
            width: this.props.width + 'px',
          }}
        >
          <div id={'player' + this.props.id} className="player"></div>
          <div className="options">
            <form onSubmit={this.handleDelayChange}>
              Delay:{' '}
              <input
                type="text"
                name="delay"
                ref={this.delayRef}
                defaultValue={formatDelay(this.state.delay)}
              />{' '}
              <input type="submit" value="Set" />
            </form>
            <input type="button" onClick={this.reset} value="Reset" />
          </div>
        </div>
      );
    } else {
      return (
        <div
          className="viewer"
          style={{
            width: this.props.width + 'px',
          }}
        >
          <VideoPicker onVideoPicked={this.handleVideoPicked} />
        </div>
      );
    }
  }
}
