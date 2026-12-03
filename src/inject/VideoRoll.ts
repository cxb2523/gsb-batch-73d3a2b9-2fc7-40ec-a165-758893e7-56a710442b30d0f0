/*
 * @description: VideoRoll class
 * @Author: Gouxinyu
 * @Date: 2022-05-31 23:27:36
 */
import WEBSITE from "../website";
import Audiohacker from "audio-hacker";
import { Flip, IMove, IFilter, Focus, FilterUnit, IRollConfig, FlipType, VideoSelector, VideoElement, OriginElementPosition, IRealVideoPlayer, VideoListItem, ActionType } from '../types/type.d';
import { nanoid } from "nanoid";
import { isVisible, sendRuntimeMessage } from "src/util";
import debounce from "src/util/debounce";
import { getName } from "./utils/getName";

export default class VideoRoll {
    static rollConfig: IRollConfig;

    static audioCtx: AudioContext | null = null;

    static audioController: Audiohacker[] = [];

    /**
     * controller of each video element, used to keep the audio graph in sync
     * with the videoElements set (and to avoid creating duplicated sources)
     */
    static audioVideoControllers: Map<HTMLVideoElement, Audiohacker> = new Map();

    /**
     * media element sources already created for the current AudioContext.
     * A media element can only create one source node per context, so keep
     * the node around if the video is removed and inserted again.
     */
    static audioSourceNodes: WeakMap<
        HTMLVideoElement,
        { context: AudioContext; node: MediaElementAudioSourceNode }
    > = new WeakMap();

    static videoElements: Set<HTMLVideoElement> = new Set();

    static documents: Document[] = [];

    static videoNumbers: number = 0;

    static videoList: VideoListItem[] = [];

    static realVideoPlayer: IRealVideoPlayer = { width: 0, height: 0, player: null };

    static originElementPosition: OriginElementPosition | null;

    static observer: MutationObserver | null;

    static setRollConfig(rollConfig: IRollConfig) {
        this.rollConfig = rollConfig;
        return this;
    }

    /**
     * get url host name
     * @returns
     */
    static getHostName(): string {
        // url reg
        const url = window.location.href;
        const urlReg = /^http(s)?:\/\/(.*?)\//;
        const hostName = urlReg.exec(url)?.[2] ?? '';

        return hostName;
    }

    /**
     * 计算视频缩放比例
     * @param dom
     * @param deg
     * @returns
     */
    static getScaleNumber(
        target: HTMLVideoElement,
        deg: number
    ): [number, number] {
        const offsetWidth = target.offsetWidth ?? 0;
        const offsetHeight = target.offsetHeight ?? 0;
        const videoWidth = target.videoWidth ?? 0;
        const videoHeight = target.videoHeight ?? 0;

        const isHorizonDeg = deg === 90 || deg === 270;

        // 根据原始视频的宽高比例，和容器的宽高比例，计算缩放比例
        const isHorizonVideo = videoWidth > videoHeight;
        const isHorizonDom = offsetWidth > offsetHeight;

        // 判断旋转后的缩放比例
        // 1.若是竖屏视频，但在横屏容器中，初始就是等比缩小的
        if (isHorizonDeg && !isHorizonVideo && isHorizonDom) {
            const scale = offsetWidth / offsetHeight;
            // if video element is shadowdom, cant get video height;
            return Number.isNaN(scale) ? [1, 1] : [scale, scale];
        }

        // 2.若是竖屏视频，横屏中，旋转回0或180
        if (!isHorizonDeg && !isHorizonVideo && isHorizonDom) {
            return [1, 1];
        }

        // 3.若是横屏视频，处在横屏容器中
        if (isHorizonDeg && isHorizonVideo && isHorizonDom) {
            const value = offsetHeight / offsetWidth;
            return Number.isNaN(value) ? [1, 1] : [value, value];
        }

        if (!isHorizonDeg && isHorizonVideo && isHorizonDom) {
            return [1, 1];
        }

        // 若是竖屏且容器为竖屏
        if (!isHorizonVideo && !isHorizonDom && isHorizonDeg) {
            const value = videoWidth / videoHeight;
            return Number.isNaN(value) ? [1, 1] : [value, value];
        }

        return [1, 1];
    }

    /**
     * get all documnets includes iframes
     */
    static updateDocuments() {
        const iframes = document.querySelectorAll("iframe") ?? [];
        const iframeEls: HTMLIFrameElement[] = Array.from(iframes).filter((v) => v.contentDocument);

        this.setRollConfig({
            ...this.rollConfig,
            iframes: Array.from(iframes).map((v) => v.src)
        })

        this.documents = [document, ...(iframeEls.map((v) => {
            if (v.contentDocument) {
                // @ts-ignore
                v.contentDocument.iframeElement = v;
            }
            return v.contentDocument as Document;
        }).filter((v) => v.querySelectorAll('video').length > 0))];

        return this;
    }

    /**
     * get all video elements
     */
    static updateVideoElements(videoSelector: VideoSelector) {
        if (!this.documents.length) return;

        this.addMaskElement();
        // this.clearOriginElementPosition();
        this.clearRealVideoPlayer();

        const videos = this.getAllVideosBySelector(videoSelector, this.documents);

        this.setVideo(videos);

        const mask = document.getElementById('video-roll-root-mask');
        if (!this.realVideoPlayer.player || this.realVideoPlayer.player?.parentElement === mask) return;

        const originElementPosition = this.findOriginElementPosition(this.realVideoPlayer.player as HTMLVideoElement);
        this.setOriginElementPosition(originElementPosition);
        return this;
    }

    static updateVideoNumbers(videoSelector: VideoSelector) {
        if (!this.documents.length) return;

        const videos = this.getAllVideosBySelector(videoSelector, this.documents);

        this.setVideo(videos);
        return this;
    }

    static getSourceElementSrc(video: HTMLVideoElement) {
        if (!video.src) {
            // twitch has no src
            const src = video.querySelector('source')?.src ?? 'no-src';
            return src;
        }
        return video.src;
    }

    static getAllVideosBySelector(videoSelector: VideoSelector, docs: Document[] | HTMLIFrameElement[]): HTMLVideoElement[] {
        const { defaultDom } = videoSelector;
        const videos: HTMLVideoElement[] = [];
        if (defaultDom) {
            docs.forEach((doc) => {
                const defaultElements: NodeListOf<HTMLVideoElement> = doc.querySelectorAll(defaultDom);
                const elements = Array.from(defaultElements).filter((element) => this.getSourceElementSrc(element));

                for (const video of elements) {
                    // @ts-ignore
                    video.parentDocument = doc;

                    if (video.dataset.rollId) {
                        continue;
                    };

                    video.setAttribute("data-roll-id", `${nanoid()}`);
                    video.setAttribute("data-roll-check", "true");
                }

                videos.push(...elements);
            })
        }

        return videos;
    }

    /**
     * set videoElements
     * @param videoSelector 
     * @param doc 
     * @returns 
     */
    static setVideo(videos: HTMLVideoElement[]) {
        const nextVideos = new Set(videos);
        let changed = false;

        this.videoElements.forEach((item) => {
            // removed videos: the controller/source are reclaimed below by
            // syncAudioControllers, and they are dropped from the set here
            if (!nextVideos.has(item)) {
                this.videoElements.delete(item);
                changed = true;
            }
        })

        for (let i = 0; i < videos.length; i++) {
            const video = videos[i];

            if (i === 0) {
                this.setRealVideoPlayer(video);
            } else if (this.isRealVideoPlayer(video)) {
                this.setRealVideoPlayer(video);
            }

            if (this.videoElements.has(video)) continue;

            this.videoElements.add(video);
            changed = true;
        }

        this.setVideoNumbers();

        if (changed) {
            // the video set changed: let the audio graph pick up the new
            // videos (and release the removed ones), then re-apply the style
            this.syncAudioControllers();
            this.applyVideoStyle();
        }

        return this;
    }

    static setVideoNumbers(): void {
        this.videoNumbers = this.videoElements.size;
    }

    static setOriginElementPosition(data: any) {
        this.originElementPosition = data;
    }

    static setRealVideoPlayer(realPlayer: HTMLVideoElement) {
        this.realVideoPlayer = {
            width: realPlayer.offsetWidth,
            height: realPlayer.offsetHeight,
            player: realPlayer
        };
    }

    /**
     * clear all cache
     */
    static clearVideoElements() {
        this.videoElements.clear();
    }

    static clearOriginElementPosition() {
        this.originElementPosition = null;
    }

    static clearRealVideoPlayer() {
        this.realVideoPlayer = { width: 0, height: 0, player: null };
    }

    static isRealVideoPlayer(player: HTMLVideoElement): boolean {
        const isSmaller = player.offsetWidth < this.realVideoPlayer.width || player.offsetHeight < this.realVideoPlayer.height;

        // this may be ads video player
        if (player.muted && player.loop && isSmaller) return false;

        if ('readyState' in player && player.readyState === 0) return false;

        if (isSmaller && player.readyState === 0) return false;

        if (player.loop && isSmaller) return false;

        if (isSmaller) return false;

        return true;
    }

    /**
     * set video rotate deg
     * @param rollConfig
     * @returns
     */
    static updateVideo(
        rollConfig: IRollConfig
    ) {
        this.setRollConfig(rollConfig);
        this.applyVideoStyle(rollConfig);

        this.updateFocus(this.realVideoPlayer.player as HTMLVideoElement, rollConfig.focus);
        this.togglePictureInPicture(rollConfig.pictureInPicture);

        return this;
    }

    /**
     * keep the injected style, the video class and the data-roll marker in
     * sync with the current config and the current videoElements set
     */
    static applyVideoStyle(rollConfig: IRollConfig = this.rollConfig) {
        if (!rollConfig) return this;

        const { deg, flip, scale, zoom, move, filter, focus } = rollConfig;

        const checkedVideos: HTMLVideoElement[] = [];

        const videos = this.videoElements.values();
        for (const target of videos) {
            if (target.dataset.rollCheck === 'false') {
                // an unchecked video must not keep any rotate style/marker
                if (target.classList.contains("video-roll-deg-scale")) {
                    target.classList.remove("video-roll-deg-scale");
                }
                if (target.dataset.roll !== 'false') {
                    target.setAttribute("data-roll", "false");
                }
                this.toggleLoop(target, false);
                continue;
            };

            checkedVideos.push(target);
        }

        // auto scale only applies when the option is on and neither the
        // config is being initialized nor the user set a custom scale;
        // otherwise the user configured scale values are used
        const primaryVideo =
            checkedVideos.find((video) => video === this.realVideoPlayer.player) ?? checkedVideos[0];

        let scaleNum: [number, number] = scale.values ?? [1, 1];

        if (
            primaryVideo &&
            rollConfig.isAutoChangeSize &&
            !rollConfig.isInit &&
            scale.mode !== 'custom'
        ) {
            scaleNum = this.getScaleNumber(primaryVideo, deg);
        }

        this.rollConfig.scale.values = scaleNum;
        this.writeStyleForScale({ deg, flip, scale: scaleNum, zoom, move, filter, focus });

        checkedVideos.forEach((dom) => {
            dom.classList.add("video-roll-deg-scale");
            dom.setAttribute("data-roll", "true");
            this.toggleLoop(dom, rollConfig.loop);
        });

        return this;
    }

    /**
     * write the rotate style into every known document
     */
    static writeStyleForScale(options: {
        deg: number,
        flip: Flip,
        scale: [number, number],
        zoom: number,
        move: IMove,
        filter: IFilter,
        focus: Focus
    }) {
        this.rollConfig.document = {
            title: typeof document !== 'undefined' ? document.title : (this.rollConfig.document?.title ?? '')
        };
        this.documents.forEach((doc) => {
            if (!this.isExistStyle(doc)) return;
            this.replaceClass(options, doc);
        });

        return this;
    }

    /**
     * update audio
     */
    static async updateAudio() {
        await this.updatePitch();
        await this.updateVolume();
        this.updatePlaybackRate();
        this.toggleMuted();
        return this;
    }

    /**
     * web muted
     */
    static toggleMuted() {
        sendRuntimeMessage(this.rollConfig.tabId, { type: ActionType.MUTED, muted: this.rollConfig.muted })
    }

    /**
     * whether audio processing is needed by the current config
     */
    static isAudioNeeded() {
        if (!this.rollConfig) return false;

        const { pitch, volume } = this.rollConfig;

        return Boolean(pitch?.on || volume !== 1);
    }

    /**
     * reset the audible effects without tearing down the audio graph
     */
    static resetAudio() {
        this.audioController.forEach((v) => {
            v.setPitchOffset(0);
            v.setVolume(1);
        })
        this.videoElements.forEach((video) => {
            (video as HTMLMediaElement).playbackRate = 1;
        })
        return this;
    }

    /**
     * whether the given context can still be used
     */
    static isAudioContextAlive(ctx: AudioContext | null): ctx is AudioContext {
        return Boolean(ctx && ctx.state !== 'closed');
    }

    static clearAudioControllers() {
        this.audioVideoControllers.forEach((controller) => {
            try {
                controller.disconnect();
            } catch (err) {
                console.debug(err);
            }
        });

        this.audioVideoControllers.clear();
        this.audioController = [];
        this.audioSourceNodes = new WeakMap();
    }

    /**
     * destroy the audio graph: stop controllers, close the context and reset
     * the cached source nodes so a restart builds a fresh graph
     */
    static destroyAudio() {
        this.clearAudioControllers();

        if (this.audioCtx) {
            try {
                if (this.audioCtx.state !== 'closed') {
                    this.audioCtx.close?.();
                }
            } catch (err) {
                console.debug(err);
            }
        }

        this.audioCtx = null;
        return this;
    }

    static async ensureAudioContext() {
        if (!this.isAudioContextAlive(this.audioCtx)) {
            if (this.audioCtx) {
                // closed contexts can't be reused, drop the stale controllers
                this.clearAudioControllers();
            }

            this.audioCtx = new AudioContext();
        }

        const audioCtx = this.audioCtx;

        if (audioCtx.state !== 'running') {
            await audioCtx.resume();
        }

        return audioCtx;
    }

    /**
     * remove controllers whose video element is no longer in videoElements
     * and create controllers for the videos that don't have one yet. the
     * current pitch/volume are applied to the new controllers immediately.
     */
    static syncAudioControllers() {
        const audioCtx = this.audioCtx;

        if (!this.isAudioContextAlive(audioCtx)) return this;

        this.audioVideoControllers.forEach((controller, video) => {
            if (this.videoElements.has(video)) return;

            try {
                controller.disconnect();
            } catch (err) {
                console.debug(err);
            }

            this.audioVideoControllers.delete(video);
        });

        this.videoElements.forEach((video) => {
            if (this.audioVideoControllers.has(video)) return;

            const node = this.getAudioSourceNode(audioCtx, video);
            if (!node) return;

            let controller: Audiohacker;
            try {
                controller = new Audiohacker(audioCtx, node);
            } catch (err) {
                // some destructured test doubles or partial environments may
                // not support a full audio graph; keep the source node cached
                console.debug(err);
                return;
            }

            const pitch = this.rollConfig?.pitch;
            const volume = this.rollConfig?.volume ?? 1;
            try {
                controller.setPitchOffset(pitch?.on ? pitch.value : 0);
                controller.setVolume(volume);
            } catch (err) {
                console.debug(err);
            }

            this.audioVideoControllers.set(video, controller);
        });

        // the public array mirrors the per-video map exactly: one controller
        // per managed video, so repeated updates can't grow it
        this.audioController = Array.from(this.audioVideoControllers.values());

        return this;
    }

    /**
     * create (or reuse) the MediaElementSource of a video for the given
     * context. a MediaElementSource can't be created twice for the same
     * media element in the same context, so reuse the cached one.
     */
    static getAudioSourceNode(audioCtx: AudioContext, video: HTMLVideoElement) {
        const cached = this.audioSourceNodes.get(video);

        if (cached && cached.context === audioCtx) {
            return cached.node;
        }

        try {
            const node = audioCtx.createMediaElementSource(video as HTMLMediaElement);
            this.audioSourceNodes.set(video, { context: audioCtx, node });
            return node;
        } catch (err) {
            console.debug(err);
            return null;
        }
    }

    static createAudiohacker() {
        if (!this.isAudioContextAlive(this.audioCtx)) return this;

        this.syncAudioControllers();

        // keep the public controller array bounded: it must never grow
        // beyond one controller per video element on repeated updates
        this.audioController = Array.from(this.audioVideoControllers.values());

        return this;
    }

    /**
     * update pitch
     * @returns
     */
    static async updatePitch() {
        const { on, value } = this.rollConfig.pitch;

        try {
            if (!on) {
                // pitch disabled: keep the graph alive (it may still be used
                // by the volume boost) and just reset the pitch offset
                this.audioController.forEach((v) => {
                    v.setPitchOffset(0);
                })
                return this;
            }

            await this.ensureAudioContext();

            this.syncAudioControllers();

            this.audioController.forEach((v) => {
                v.setPitchOffset(value);
            })
        } catch (err) {
            console.debug(err);
        }

        return this;
    }

    /**
     * update volume
     * @returns
     */
    static async updateVolume() {
        const volume = this.rollConfig.volume;

        try {
            // no pitch and no volume boost: nothing needs an audio graph
            if (volume === 1 && !this.isAudioNeeded() && !this.isAudioContextAlive(this.audioCtx)) {
                return this;
            }

            if (!this.isAudioContextAlive(this.audioCtx)) {
                await this.ensureAudioContext();
            }

            this.syncAudioControllers();

            this.audioController.forEach((v) => {
                v.setVolume(volume);
            });
        } catch (err) {
            console.debug(err);
        }

        return this;
    }

    static getFilterStyle(filter: IFilter) {
        let filterStyle = '';

        Object.keys(filter).filter((type) => type !== 'mode').forEach((type: string) => {
            filterStyle += ` ${type}(${filter[type as keyof IFilter]}${(FilterUnit as any)[type]})`;
        });

        return filterStyle;
    }

    /**
     * change class content
     * @param deg
     * @param scaleNum
     */
    static replaceClass(rollConfig: {
        deg: number,
        flip: Flip,
        scale: [number, number],
        zoom: number,
        move: IMove,
        filter: IFilter,
        focus: Focus
    },
        doc = document
    ) {
        const { deg, flip, scale, zoom, move, filter, focus } = rollConfig;
        const degScale = doc.getElementById("video-roll-deg-scale") as HTMLElement;

        const filterStyle = filter.mode === 'custom' ? this.getFilterStyle(filter) : filter.mode;
        degScale.innerHTML = `.video-roll-deg-scale { 
            transform: ${FlipType[flip]} rotate(${deg}deg) scale3d(${zoom}, ${zoom}, 1) scale(${scale[0]}, ${scale[1]}) translate(${move.x}%, ${-move.y}%) !important; 
            filter: ${filterStyle}; 
        }
        `;

        return this;
    }

    /**
     * 是否存在class
     * @returns
     */
    static isExistStyle(doc: Document) {
        const degScale = doc.getElementById("video-roll-deg-scale");

        return degScale ?? null;
    }

    /**
     * get video dom selector
     * @param hostName
     * @returns
     */
    static getVideoSelector(hostName: string) {
        let videoSelector = {
            defaultDom: 'video'
        };

        if (!hostName) {
            return videoSelector;
        }

        for (const key of Object.keys(WEBSITE)) {
            if (hostName.includes(key)) {
                const target = WEBSITE[key];
                videoSelector = target.videoSelector;
                return videoSelector;
            }
        }

        return videoSelector;
    }

    /**
     * get roll config
     * @returns
     */
    static getRollConfig() {
        return this.rollConfig;
    }

    /**
     * add style
     * @returns
     */
    static addStyleClass(isClear: boolean = false) {
        const { storeThisTab, store } = this.getRollConfig();

        this.documents.forEach((doc) => {
            const styles = this.isExistStyle(doc);

            if (styles) {
                if (!isClear) return this;

                if (!storeThisTab && !store) {
                    styles.innerHTML = `
                    .video-roll-deg-scale {}
                `;
                    return this;
                }

                return this;
            }

            const degScale = doc.createElement("style");
            degScale.innerHTML = `
                .video-roll-deg-scale {}
            `;

            degScale.setAttribute("id", "video-roll-deg-scale");
            degScale.setAttribute("type", "text/css");

            const focusStyle = doc.createElement("style");
            focusStyle.innerHTML = ``;
            focusStyle.setAttribute("id", "video-roll-focus-style");
            focusStyle.setAttribute("type", "text/css");

            const head = doc.getElementsByTagName("head")[0];

            if (head) {
                head.appendChild(degScale);
                head.appendChild(focusStyle);
            }

            this.addMaskElement();
        });

        if (storeThisTab) {
            this.updateVideo(this.rollConfig);
        }

        return this;
    }

    /**
     * add mask element(for focus mode)
     */
    static addMaskElement() {
        if (!document.body) return;

        if (!document.getElementById('video-roll-root-mask')) {
            const mask = document.createElement("div");
            mask.setAttribute("id", "video-roll-root-mask");
            document.body.appendChild(mask);
        }
    }

    /**
     * find the video's root wrapper element
     * @param dom
     * @param rect
     * @returns
     */
    static findOriginElementPosition(video: HTMLVideoElement): any {
        const { parentElement, previousElementSibling, nextElementSibling } = video;
        return {
            parentElement,
            previousElementSibling,
            nextElementSibling,
            style: {
                width: video.offsetWidth,
                height: video.offsetHeight
            }
        }
    }

    /**
     * update focus mode
     * @param doc
     * @param video 
     * @param focus
     * @returns
     */
    static updateFocus(video: HTMLVideoElement, focus: Focus) {
        if (typeof document === 'undefined') return this;

        const mask = document.getElementById('video-roll-root-mask');
        const focusStyle = document.getElementById('video-roll-focus-style') as HTMLStyleElement;
    
        if (focusStyle) {
            focusStyle.innerHTML = `#video-roll-root-mask {
                display: ${focus.on ? 'block' : 'none'};
                position: fixed;
                left: 0;
                top: 0;
                width: 100%;
                height: 100%;
                backdrop-filter: ${focus.blur ? 'blur(10px)' : 'unset'};
                z-index: 20000 !important;
                background-color: ${focus.backgroundColor};
            }
            
            .video-roll-focus {
                width: ${this.originElementPosition?.style.width}px;
                height: ${this.originElementPosition?.style.height}px;
                position: absolute;
                left: 0;
                right: 0;
                top: 0;
                bottom: 0;
                margin: auto;
                border-radius: ${focus.rounded ? '10px' : 'unset'}
            }`
        }

        if (!video) return this;

        if (!focus.on && this.originElementPosition && mask) {
            const { parentElement, nextElementSibling } = this.originElementPosition;
            if (video.parentElement === mask && parentElement) {
                video.classList.remove('video-roll-focus');
                if (video.classList.contains('video-roll-no-controls')) {
                    video.classList.remove('video-roll-no-controls');
                    video.controls = false;
                }

                if (nextElementSibling) {
                    parentElement.insertBefore(video, nextElementSibling)
                } else {
                    parentElement.appendChild(video);
                }
            }

            return this;
        }

        if (focus.on && this.originElementPosition && mask) {
            mask.appendChild(video);
            video.classList.add('video-roll-focus');

            if (!video.controls) {
                video.classList.add('video-roll-no-controls');
                video.controls = true;
            }
        }

        return this;
    }

    static updatePlaybackRate() {
        const playbackRate = this.rollConfig.playbackRate;

        try {
            this.videoElements.forEach((video) => {
                (video as HTMLMediaElement).playbackRate = playbackRate;
            })
        } catch (err) {
            console.debug(err);
        }
    }

    /**
     * HTMLVideoElement.requestPictureInPicture()
     */
    static togglePictureInPicture(pictureInPicture: boolean) {
        if (typeof document === 'undefined') return;

        if (!pictureInPicture && document.pictureInPictureElement) {
            document.exitPictureInPicture();
            return;
        }

        try {
            if (pictureInPicture && document.pictureInPictureEnabled && this.realVideoPlayer.player) {
                this.realVideoPlayer.player.requestPictureInPicture();
            }
        } catch (err) { console.debug(err); }
    }

    static toggleLoop(video: HTMLVideoElement, loop: boolean) {
        video.loop = loop;
    }

    static buildVideoList() {
        return this.videoList.map((v) => ({
            name: v.name,
            id: v.id,
            visible: v.visible,
            checked: v.checked,
            posterUrl: v.posterUrl,
            duration: v.duration,
            isReal: v.isReal
        }))
    }

    static getVideoVisibleObserver(video: HTMLVideoElement, item: any, callback: Function) {
        const intersectionObserver = new IntersectionObserver((entries) => {
            if (entries[0].intersectionRatio <= 0) {
                video.setAttribute('data-roll-visible', 'false');
                item.visible = isVisible(video);

                callback({
                    text: String(this.videoNumbers),
                    videoList: this.buildVideoList()
                })
                return;
            }

            video.setAttribute('data-roll-visible', 'true');
            item.visible = isVisible(video);
            callback({
                text: String(this.videoNumbers),
                videoList: this.buildVideoList()
            })
        });

        intersectionObserver.observe(video);

        return intersectionObserver;
    }

    static capture(video = this.realVideoPlayer.player): Promise<any> {
        const rect = (video as HTMLVideoElement).getBoundingClientRect();
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');

        canvas.width = rect.width;
        canvas.height = rect.height;

        context?.drawImage((video as HTMLVideoElement), 0, 0, canvas.width, canvas.height);
        // 获取canvas内容作为图像
        return Promise.resolve(canvas.toDataURL('image/png'));
    }

    static getVideoInfo(video: HTMLVideoElement, index: number) {
        const src = this.getSourceElementSrc(video);
        const time = Math.ceil(video.duration * 10 / 60) / 10;
        const duration = isNaN(time) ? 0 : time;
        if (this.rollConfig.crossorigin) {
            video.setAttribute('crossorigin', 'anonymous');
        }
        let dataURL = '';
        let name = `video ${index + 1}`;
        const isReal = this.realVideoPlayer.player === video;
        try {
            const url = new URL(src);
            name = getName(url);
            return this.capture(video).then((dataURL: string) => {
                return {
                    posterUrl: dataURL,
                    duration,
                    name,
                    isReal
                }
            });
        } catch (err) {
            console.debug(err);
            return Promise.resolve({
                posterUrl: dataURL,
                duration,
                name,
                isReal
            })
        }
        
    }

    static async useVideoChanged(callback: Function) {
        const videoSelector = this.getVideoSelector(this.getHostName())
        this.updateDocuments().updateVideoElements(videoSelector);

        const videos = [...this.videoElements];
        const infos = await Promise.all(videos.map((v, index) => this.getVideoInfo(v, index)))
        
        this.videoList = videos.map((v, index) => {
            const item: any = {
                id: v.dataset.rollId,
                visible: v.dataset.rollVisible === 'true' ? true : false,
                checked: v.dataset.rollCheck === 'true' ? true : false,
                ...infos[index]
            };

            // item.visibleObserver = this.getVideoVisibleObserver(v, item, callback)

            return item
        });

        callback({
            text: String(this.videoNumbers),
            videoList: this.buildVideoList()
        })
    }

    /**
     * update video number
     * @param callback 
     */
    static observeVideo(callback: Function) {
        if (this.rollConfig?.enable === false) return this;

        this.useVideoChanged(callback);

        try {
            const elementToObserve = document.querySelector("body") as Node;
            if (!elementToObserve) return this;

            if (!this.observer) {
                this.observer = new MutationObserver(debounce((mutationList: any) => {
                    this.useVideoChanged(callback);
                }, 300));

                this.observer.observe(elementToObserve, { childList: true, subtree: true, attributes: true });
            }
        } catch (err) {
            console.debug(err);
        }

        return this;
    }

    static updateVideoCheck(ids: any[]) {
        const elements = Array.from(this.videoElements);
        this.videoList.forEach(v => {
            const video = elements.find(x => x.dataset.rollId === v.id);
            if (video) {
                video.dataset.rollCheck = ids.includes(video.dataset.rollId) ? 'true' : 'false';
            }
        });

        this.videoList = this.videoList.map((v: any, index) => {
            v.checked = ids.includes(v.id);
            return v;
        });

        this.updateVideo(this.rollConfig);
        return this;
    }

    static removeStyle(target: HTMLElement) {
        target?.classList?.remove("video-roll-highlight");
        target?.classList?.remove("video-roll-deg-scale");
        target?.classList?.remove("video-roll-focus");

        if (typeof document !== 'undefined') {
            document.getElementById('video-roll-deg-scale')?.remove();
            document.getElementById('video-roll-focus-style')?.remove();
        }
    }

    static stop() {
        this.videoElements.forEach((v) => {
            this.removeStyle(v);
        });

        // tear down the audio graph as well: a closed AudioContext can never
        // be reused, so re-enabling must build a brand new context/controller
        this.resetAudio();
        this.destroyAudio();

        if (this.rollConfig?.focus?.on) {
            this.updateFocus(this.realVideoPlayer.player as HTMLVideoElement, { on: false } as Focus);
            const mask = typeof document !== 'undefined'
                ? document.getElementById('video-roll-root-mask') as HTMLElement
                : null;
            mask?.remove();
        }

        if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
        }

        if (this.rollConfig?.pictureInPicture) {
            this.togglePictureInPicture(false);
        }

        // the videos are not managed by the extension anymore, drop every
        // data-roll marker so a restart starts from a clean state
        this.videoElements.forEach((v) => {
            v.classList?.remove("video-roll-deg-scale");
            v.setAttribute?.("data-roll", "false");
        });

        this.clearRealVideoPlayer();
        this.clearOriginElementPosition();
        this.clearVideoElements();
        this.documents = [];
        this.videoNumbers = 0;
        this.videoList = [];
    }

    /**
     * re-apply the current configuration after a stop()/enable cycle
     */
    static restart(callback?: Function) {
        const config = this.getRollConfig();

        if (!config || config.enable === false) return this;

        this.videoElements.clear();
        this.videoList = [];
        this.documents = [];

        // rebuild everything from scratch: documents, injected styles, the
        // video set and the audio graph (the old context was destroyed in
        // stop(), so updateAudio() creates a new one)
        this.updateDocuments().addStyleClass();
        this.updateVideoElements(this.getVideoSelector(this.getHostName()));
        this.updateVideo(config);

        return this.updateAudio().then(() => {
            if (typeof callback === 'function') {
                this.useVideoChanged(callback);
            }
            return this;
        });
    }
}
