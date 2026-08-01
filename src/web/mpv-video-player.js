(function() {
    function getMediaStreamAudioTracks(mediaSource) {
        return mediaSource.MediaStreams.filter(s => s.Type === 'Audio');
    }

    // Convert Jellyfin global MediaStream.Index to 1-based type-relative index
    function getRelativeIndexByType(mediaStreams, jellyIndex, streamType) {
        let relIndex = 1;
        for (const source of mediaStreams) {
            if (source.Type !== streamType || source.IsExternal) continue;
            if (source.Index === jellyIndex) return relIndex;
            relIndex += 1;
        }
        return null;
    }

    function getStreamByIndex(mediaStreams, index) {
        return mediaStreams.find(s => s.Index === index) || null;
    }

    function formatPipTime(ms) {
        const total = Math.max(0, Math.round(ms / 1000));
        const h = Math.floor(total / 3600);
        const m = Math.floor((total % 3600) / 60);
        const s = String(total % 60).padStart(2, '0');
        return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
    }

    // Inline glyphs for the PiP hover overlay (Apple TV aesthetic).
    const PIP_ICONS = {
        close: '<svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>',
        restore: '<svg viewBox="0 0 24 24"><path d="M19 19H5V5h9V3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-9h-2v9z"/><path d="M21 3h-6l2.3 2.3-4.6 4.6 1.4 1.4 4.6-4.6L21 9z"/></svg>',
        play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
        pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
        back10: '<svg viewBox="0 0 24 24"><path d="M12 5V1L7 6l5 5V7c3.3 0 6 2.7 6 6s-2.7 6-6 6-6-2.7-6-6H4c0 4.4 3.6 8 8 8s8-3.6 8-8-3.6-8-8-8z"/><text x="12" y="16" text-anchor="middle" font-size="7.5" font-weight="bold" stroke="none">10</text></svg>',
        fwd10: '<svg viewBox="0 0 24 24"><path d="M12 5V1l5 5-5 5V7c-3.3 0-6 2.7-6 6s2.7 6 6 6 6-2.7 6-6h2c0 4.4-3.6 8-8 8s-8-3.6-8-8 3.6-8 8-8z"/><text x="12" y="16" text-anchor="middle" font-size="7.5" font-weight="bold" stroke="none">10</text></svg>'
    };

    const PIP_STYLE = `
        html.jfn-pip .videoOsdBottom,
        html.jfn-pip .osdHeader,
        html.jfn-pip .skinHeader,
        html.jfn-pip .upNextContainer,
        html.jfn-pip .dialogContainer,
        html.jfn-pip .dialogBackdrop { display: none !important; }
        html.jfn-pip, html.jfn-pip body { cursor: default !important; }
        .jfnPipOverlay { position: fixed; inset: 0; z-index: 3000; opacity: 0; transition: opacity .25s ease; pointer-events: none; user-select: none; -webkit-user-select: none; }
        .jfnPipOverlay.jfnPipVisible { opacity: 1; }
        .jfnPipOverlay.jfnPipVisible .jfnPipBtn,
        .jfnPipOverlay.jfnPipVisible .jfnPipTrack { pointer-events: auto; }
        .jfnPipBtn { display: flex; align-items: center; justify-content: center; border: 0; padding: 0; border-radius: 50%; background: rgba(0,0,0,.5); color: #fff; cursor: pointer; pointer-events: none; transition: background .15s ease, transform .15s ease; }
        .jfnPipBtn:hover { background: rgba(0,0,0,.7); }
        .jfnPipBtn:active { transform: scale(.92); }
        .jfnPipBtn svg { width: 55%; height: 55%; fill: currentColor; }
        .jfnPipClose { position: absolute; top: 10px; left: 10px; width: 32px; height: 32px; }
        .jfnPipRestore { position: absolute; top: 10px; right: 10px; width: 32px; height: 32px; }
        .jfnPipCenter { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); display: flex; align-items: center; gap: 18px; }
        .jfnPipCenter .jfnPipBtn { width: 42px; height: 42px; }
        .jfnPipCenter .jfnPipPlayPause { width: 54px; height: 54px; }
        .jfnPipScrub { position: absolute; left: 12px; right: 12px; bottom: 10px; display: flex; align-items: center; gap: 8px; padding: 6px 12px; border-radius: 999px; background: rgba(0,0,0,.5); color: #fff; font-size: 11px; font-variant-numeric: tabular-nums; pointer-events: none; }
        .jfnPipTrack { position: relative; flex: 1; height: 4px; border-radius: 2px; background: rgba(255,255,255,.3); cursor: pointer; }
        .jfnPipFill { position: absolute; top: 0; left: 0; bottom: 0; width: 0%; border-radius: 2px; background: #fff; }`;

    class mpvVideoPlayer extends window.MpvPlayerBase {
        constructor(args) {
            super(args);
            const { loading, appRouter, globalize, dashboard, playbackManager } = args;
            this.loading = loading;
            this.appRouter = appRouter;
            this.globalize = globalize;
            this.playbackManager = playbackManager;
            if (dashboard && dashboard.default) {
                this.setTransparency = dashboard.default.setBackdropTransparency.bind(dashboard);
            } else {
                this.setTransparency = () => {};
            }

            this.id = 'mpvvideoplayer';
            this.logTag = 'Video';
            this.name = 'MPV Video Player';
            this.syncPlayWrapAs = 'htmlvideoplayer';
            this.priority = -1;
            this.useFullSubtitleUrls = true;
            this.isLocalPlayer = true;
            this.isFetching = false;

            window._mpvVideoPlayerInstance = this;

            this._videoDialog = undefined;
            this._currentSrc = undefined;
            this._timeUpdated = false;
            this._currentPlayOptions = undefined;
            this._endedPending = false;
            this._pipEnabled = false;
            this._pipOverlay = undefined;
            this._pipEls = undefined;
            this._pipHandlers = undefined;
            this._pipHideTimer = undefined;

            // Support jellyfin-web v10.10.7
            this._currentAspectRatio = undefined;

            this.handlers.onPlaying = () => {
                if (!this._started) {
                    this._started = true;
                    this.loading.hide();
                    const dlg = this._videoDialog;
                    // Remove poster so video shows through from subsurface
                    if (dlg) {
                        const poster = dlg.querySelector('.mpvPoster');
                        if (poster) poster.remove();
                    }
                    // "fullscreen" = fills entire web content area, not the actual screen
                    if (this._currentPlayOptions?.fullscreen) {
                        this.appRouter.showVideoOsd();
                        if (dlg) dlg.style.zIndex = 'unset';
                    }
                    window.api.player.setVideoRectangle(0, 0, 0, 0);
                }
                this._emitPlaying();
            };

            this.handlers.onTimeUpdate = (time) => {
                if (time && !this._timeUpdated) this._timeUpdated = true;
                this._seeking = false;
                this._currentTime = time;
                this.events.trigger(this, 'timeupdate');
                if (this._pipOverlay) this._pipUpdateProgress();
            };

            this.handlers.onEnded = () => {
                if (!this._endedPending) {
                    this._endedPending = true;
                    this.onEndedInternal();
                }
            };

            this.handlers.onError = (error) => {
                this.removeMediaDialog();
                console.error(`[Media] [${this.logTag}] media error:`, error);
                this.events.trigger(this, 'error', [{ type: 'mediadecodeerror' }]);
            };
        }

        async play(options) {
            console.debug(`[Media] [${this.logTag}] play() called with options:`, options);
            this._started = false;
            this._timeUpdated = false;
            this._currentTime = null;
            this._endedPending = false;
            if (options.resetSubtitleOffset !== false) this.resetSubtitleOffset();
            if (options.fullscreen) this.loading.show();  // fills entire web content area, not the actual screen
            await this.createMediaElement(options);
            console.debug(`[Media] [${this.logTag}] createMediaElement done, calling setCurrentSrc`);
            const result = await this.setCurrentSrc(options);

            // needed when only audio is single external
            const externalAudio = options.mediaSource?.MediaStreams?.find(s => s.Type === 'Audio' && s.IsExternal);
            if (externalAudio && options.playMethod !== 'Transcode') {
                this.setAudioStreamIndex(externalAudio.Index);
            }
            return result;
        }

        get mediaType() { return 'video'; }

        _resolveTracks(options) {
            const streams = options.mediaSource?.MediaStreams || [];
            let defaultAudioIdx = options.mediaSource.DefaultAudioStreamIndex ?? -1;
            const defaultSubIdx = options.mediaSource.DefaultSubtitleStreamIndex ?? -1;

            if (defaultAudioIdx < 0) {
                const fallback = streams.find(s => s.Type === 'Audio' && !s.IsExternal)
                    ?? streams.find(s => s.Type === 'Audio');
                if (fallback) defaultAudioIdx = fallback.Index;
            }

            // Mirror jellyfin-web's UI selection exactly: feed mpv the relative
            // index for DefaultAudioStreamIndex, or TRACK_DISABLE if none is selected.
            // mpv auto track selection is completely disabled as it conflicts with
            // the fact that jellyfin-web is ultimately responsible for that.
            let audioParam = MpvPlayerBase.TRACK_DISABLE;
            let externalAudioUrl = null;
            if (options.playMethod === 'Transcode') {
                // Server bakes the chosen audio into the transcoded output
                // (single audio track in the m3u8). Source MediaStreams indexing
                // doesn't apply — see htmlVideoPlayer/plugin.js:514 for the same
                // logic. Don't audio-add either; audio is already in the stream.
                audioParam = 1;
            } else if (defaultAudioIdx >= 0) {
                const audioStream = getStreamByIndex(streams, defaultAudioIdx);
                if (audioStream && audioStream.DeliveryMethod === 'External' && audioStream.DeliveryUrl) {
                    externalAudioUrl = audioStream.DeliveryUrl;
                } else {
                    const relIdx = getRelativeIndexByType(streams, defaultAudioIdx, 'Audio');
                    audioParam = relIdx != null ? relIdx : MpvPlayerBase.TRACK_DISABLE;
                }
            }

            let subParam = MpvPlayerBase.TRACK_DISABLE;
            let externalSubUrl = null;
            if (defaultSubIdx >= 0) {
                const subStream = getStreamByIndex(streams, defaultSubIdx);
                if (subStream && subStream.DeliveryMethod === 'External' && subStream.DeliveryUrl) {
                    externalSubUrl = subStream.DeliveryUrl;
                } else {
                    const relIdx = getRelativeIndexByType(streams, defaultSubIdx, 'Subtitle');
                    subParam = relIdx != null ? relIdx : MpvPlayerBase.TRACK_DISABLE;
                }
            }

            return { videoParam: 1, audioParam, subParam, externalAudioUrl, externalSubUrl };
        }

        _beforeLoad(options) {
            window.api.player.setAspectMode(options?.aspectRatio || this.getAspectRatio());
        }

        setSubtitleStreamIndex(index) {
            if (index == null || index < 0) {
                window.api.player.setSubtitleStream(MpvPlayerBase.TRACK_DISABLE);
                return;
            }
            const streams = this._currentPlayOptions?.mediaSource?.MediaStreams || [];
            const stream = getStreamByIndex(streams, index);
            if (stream && stream.DeliveryMethod === 'External' && stream.DeliveryUrl) {
                window.api.player.addSubtitleStream(stream.DeliveryUrl);
                return;
            }
            const relIdx = getRelativeIndexByType(streams, index, 'Subtitle');
            window.api.player.setSubtitleStream(relIdx != null ? relIdx : MpvPlayerBase.TRACK_DISABLE);
        }

        setSecondarySubtitleStreamIndex(index) {}

        resetSubtitleOffset() {
            this._currentSubtitleOffset = 0;
            this._showSubtitleOffset = false;
            window.api.player.setSubtitleDelay(0);
        }

        enableShowingSubtitleOffset() { this._showSubtitleOffset = true; }
        disableShowingSubtitleOffset() { this._showSubtitleOffset = false; }
        isShowingSubtitleOffsetEnabled() { return this._showSubtitleOffset === true; }
        setSubtitleOffset(offset) {
            const v = parseFloat(offset) || 0;
            this._currentSubtitleOffset = v;
            window.api.player.setSubtitleDelay(Math.round(v * 1000));
        }
        getSubtitleOffset() { return this._currentSubtitleOffset || 0; }

        setAudioStreamIndex(index) {
            if (index == null || index < 0) {
                window.api.player.setAudioStream(MpvPlayerBase.TRACK_DISABLE);
                return;
            }
            const streams = this._currentPlayOptions?.mediaSource?.MediaStreams || [];
            const stream = getStreamByIndex(streams, index);
            if (stream?.IsExternal) {
                // External audio isn't part of the source container and the server
                // doesn't pre-publish a DeliveryUrl for it, so we can't audio-add
                // client-side. Re-enter playbackManager with canSetAudioStreamIndex
                // forced false so it routes through changeStream — the server then
                // regenerates the playback URL with the external audio attached.
                this._forceServerReload = true;
                try {
                    this.playbackManager.setAudioStreamIndex(index, this);
                } finally {
                    this._forceServerReload = false;
                }
                return;
            }
            const relIdx = getRelativeIndexByType(streams, index, 'Audio');
            window.api.player.setAudioStream(relIdx != null ? relIdx : MpvPlayerBase.TRACK_DISABLE);
        }

        stop(destroyPlayer) {
            // Exit PiP before the (async) mpv stop unloads the file: the
            // native window-size restore needs dwidth/dheight to still be
            // valid, and mpv services queued requests in order.
            if (this._pipEnabled) this.setPictureInPictureEnabled(false);
            if (!destroyPlayer && this._videoDialog && this._currentPlayOptions?.backdropUrl) {
                const dlg = this._videoDialog;
                const url = this._currentPlayOptions.backdropUrl;
                if (!dlg.querySelector('.mpvPoster')) {
                    const poster = document.createElement('div');
                    poster.classList.add('mpvPoster');
                    poster.style.cssText = `position:absolute;top:0;left:0;right:0;bottom:0;background:#000 url('${url}') center/cover no-repeat;`;
                    dlg.appendChild(poster);
                }
            }
            window.api.player.stop();
            this.handlers.onEnded();
            if (destroyPlayer) this.destroy();
            return Promise.resolve();
        }

        removeMediaDialog() {
            // PiP exit must precede the stop — see stop() above.
            if (this._pipEnabled) this.setPictureInPictureEnabled(false);
            window.api.player.stop();
            if (window.jmpNative) window.jmpNative.playerOsdActive(false);
            window.api.player.setVideoRectangle(-1, 0, 0, 0);
            document.body.classList.remove('hide-scroll');
            const dlg = this._videoDialog;
            if (dlg) {
                this.setTransparency(0);
                this._videoDialog = null;
                dlg.parentNode.removeChild(dlg);
            }
        }

        destroy() {
            this.removeMediaDialog();
            this.disconnectSignals();

            // Support jellyfin-web v10.10.7
            this._currentAspectRatio = undefined;
        }

        createMediaElement(options) {
            let dlg = document.querySelector('.videoPlayerContainer');
            const isNewDlg = !dlg;
            if (isNewDlg) {
                if (window.jmpNative) window.jmpNative.playerOsdActive(true);
                dlg = document.createElement('div');
                dlg.classList.add('videoPlayerContainer');
                dlg.style.cssText = 'position:fixed;top:0;bottom:0;left:0;right:0;display:flex;align-items:center;background:transparent;';
                if (options.fullscreen) dlg.style.zIndex = 1000;  // fills entire web content area, not the actual screen
                document.body.insertBefore(dlg, document.body.firstChild);
                this._videoDialog = dlg;

                this.connectSignals();
                if (window.jmpNative) {
                    window.jmpNative.notifyRateChange(this._playRate);
                }
            } else {
                this._videoDialog = dlg;
            }

            const existing = dlg.querySelector('.mpvPoster');
            if (existing) existing.remove();
            const poster = document.createElement('div');
            poster.classList.add('mpvPoster');
            const bg = options.backdropUrl
                ? `#000 url('${options.backdropUrl}') center/cover no-repeat`
                : '#000';
            poster.style.cssText = `position:absolute;top:0;left:0;right:0;bottom:0;background:${bg};`;

            const ready = new Promise((resolve) => {
                if (isNewDlg && options.fullscreen) {
                    dlg.style.animation = 'mpv-video-zoomin 240ms ease-in normal';
                    dlg.addEventListener('animationend', resolve, { once: true });
                } else {
                    resolve();
                }
            });
            if (isNewDlg) ready.then(() => this.setTransparency(2));
            dlg.appendChild(poster);

            if (options.fullscreen) document.body.classList.add('hide-scroll');  // fills entire web content area, not the actual screen
            return ready;
        }

        canPlayMediaType(mediaType) {
            return (mediaType || '').toLowerCase() === 'video';
        }
        canPlayItem(item) { return this.canPlayMediaType(item.MediaType); }
        supportsPlayMethod() { return true; }
        static getSupportedFeatures() { return ['PlaybackRate', 'SetAspectRatio', 'PictureInPicture']; }
        supports(feature) { return mpvVideoPlayer.getSupportedFeatures().includes(feature); }
        isFullscreen() { return window._isFullscreen === true; }
        toggleFullscreen() {
            if (window.jmpNative) window.jmpNative.toggleFullscreen();
        }

        setPlaybackRate(value) {
            super.setPlaybackRate(value);
            if (window.jmpNative) window.jmpNative.notifyRateChange(value);
        }

        canSetAudioStreamIndex() { return !this._forceServerReload; }
        setPictureInPictureEnabled(enabled) {
            enabled = !!enabled;
            if (enabled === this._pipEnabled) return;
            this._pipEnabled = enabled;
            if (window.jmpNative && window.jmpNative.pipSet) window.jmpNative.pipSet(enabled);
            if (enabled) {
                this._pipOverlayCreate();
            } else {
                this._pipOverlayDestroy();
            }
        }

        // ---- PiP hover overlay (Apple TV-style minimal chrome) ----
        // Created on PiP entry, torn down by _pipOverlayDestroy() from the
        // single exit path: setPictureInPictureEnabled(false), which every
        // PiP unwind (stop, removeMediaDialog, restore button, native)
        // already funnels through.

        _pipOverlayCreate() {
            if (this._pipOverlay) return;
            if (!document.getElementById('jfnPipStyle')) {
                const style = document.createElement('style');
                style.id = 'jfnPipStyle';
                style.textContent = PIP_STYLE;
                document.head.appendChild(style);
            }
            document.documentElement.classList.add('jfn-pip');

            const overlay = document.createElement('div');
            overlay.classList.add('jfnPipOverlay');
            overlay.innerHTML = `
                <button class="jfnPipBtn jfnPipClose" title="Stop">${PIP_ICONS.close}</button>
                <button class="jfnPipBtn jfnPipRestore" title="Exit picture in picture">${PIP_ICONS.restore}</button>
                <div class="jfnPipCenter">
                    <button class="jfnPipBtn jfnPipBack10" title="Back 10 seconds">${PIP_ICONS.back10}</button>
                    <button class="jfnPipBtn jfnPipPlayPause" title="Play/Pause"></button>
                    <button class="jfnPipBtn jfnPipFwd10" title="Forward 10 seconds">${PIP_ICONS.fwd10}</button>
                </div>
                <div class="jfnPipScrub">
                    <span class="jfnPipElapsed">0:00</span>
                    <div class="jfnPipTrack"><div class="jfnPipFill"></div></div>
                    <span class="jfnPipRemaining">-0:00</span>
                </div>`;
            document.body.appendChild(overlay);
            this._pipOverlay = overlay;
            this._pipEls = {
                playPause: overlay.querySelector('.jfnPipPlayPause'),
                track: overlay.querySelector('.jfnPipTrack'),
                fill: overlay.querySelector('.jfnPipFill'),
                elapsed: overlay.querySelector('.jfnPipElapsed'),
                remaining: overlay.querySelector('.jfnPipRemaining')
            };

            overlay.querySelector('.jfnPipClose').addEventListener('click', () => {
                // Stop cleanly through playbackManager (equivalent to OSD
                // stop); stop() unwinds PiP before mpv unloads.
                if (this.playbackManager?.stop) this.playbackManager.stop();
                else this.stop(false);
            });
            overlay.querySelector('.jfnPipRestore').addEventListener('click', () => {
                this.setPictureInPictureEnabled(false);
            });
            overlay.querySelector('.jfnPipBack10').addEventListener('click', () => this._pipSeekBy(-10000));
            overlay.querySelector('.jfnPipFwd10').addEventListener('click', () => this._pipSeekBy(10000));
            this._pipEls.playPause.addEventListener('click', () => {
                // Through playbackManager (default = current, possibly
                // SyncPlay-wrapped, player) so group state stays consistent.
                if (this.playbackManager?.playPause) this.playbackManager.playPause();
                else if (this.paused()) this.unpause();
                else this.pause();
            });
            this._pipEls.track.addEventListener('click', (e) => {
                const dur = this.duration();
                if (!dur) return;
                const rect = this._pipEls.track.getBoundingClientRect();
                const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
                this._pipSeekTo(Math.round(frac * dur));
            });

            const h = this._pipHandlers = {
                onMouseMove: () => this._pipShowOverlay(),
                onMouseOut: (e) => {
                    if (!e.relatedTarget) this._pipHideOverlay();
                },
                isControl: (e) => !!e.target.closest?.('.jfnPipBtn, .jfnPipTrack'),
                lastDown: 0,
                lastX: 0,
                lastY: 0,
                onMouseDown: (e) => {
                    if (e.button !== 0) return;
                    if (h.isControl(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                    // Double-press detection by timing, like native-shim's:
                    // the native input path doesn't deliver DOM click counts,
                    // so a real mouse never produces detail=2 / dblclick here.
                    const now = Date.now();
                    const dx = e.clientX - h.lastX;
                    const dy = e.clientY - h.lastY;
                    if ((now - h.lastDown) < 500 && (dx * dx + dy * dy) < 25) {
                        h.lastDown = 0;
                        if (this.playbackManager?.playPause) this.playbackManager.playPause();
                        else if (this.paused()) this.unpause();
                        else this.pause();
                        return; // second press: pause, not a window move
                    }
                    h.lastDown = now;
                    h.lastX = e.clientX;
                    h.lastY = e.clientY;
                    // Drag-anywhere: any non-control left press moves the window.
                    if (window.jmpNative && window.jmpNative.windowStartMove) window.jmpNative.windowStartMove();
                },
                // jellyfin-web's video OSD toggles play/pause on POINTERUP (not
                // click), so every background press/release/click is fenced off
                // from the page here; pausing is only the center button and
                // double-click. Controls keep normal click flow. pointerdown
                // must not be preventDefault-ed or its compatibility mousedown
                // (the drag trigger above) is cancelled.
                onSwallow: (e) => {
                    if (h.isControl(e)) return;
                    if (e.type !== 'pointerdown') e.preventDefault();
                    e.stopPropagation();
                },
                onDblClick: (e) => {
                    // Pause is driven by the timing detector in onMouseDown;
                    // any synthesized dblclick is only fenced off from the page.
                    if (h.isControl(e)) return;
                    e.preventDefault();
                    e.stopPropagation();
                },
                onPauseState: () => this._pipUpdatePlayPause()
            };
            document.addEventListener('mousemove', h.onMouseMove);
            document.addEventListener('mouseout', h.onMouseOut);
            document.addEventListener('mousedown', h.onMouseDown, true);
            for (const t of ['pointerdown', 'pointerup', 'mouseup', 'click']) {
                document.addEventListener(t, h.onSwallow, true);
            }
            document.addEventListener('dblclick', h.onDblClick, true);
            this.events.on(this, 'pause', h.onPauseState);
            this.events.on(this, 'unpause', h.onPauseState);
            this.events.on(this, 'playing', h.onPauseState);

            this._pipUpdatePlayPause();
            this._pipUpdateProgress();
            this._pipShowOverlay();
        }

        _pipOverlayDestroy() {
            const overlay = this._pipOverlay;
            if (!overlay) return;
            this._pipOverlay = undefined;
            this._pipEls = undefined;
            if (this._pipHideTimer) {
                clearTimeout(this._pipHideTimer);
                this._pipHideTimer = undefined;
            }
            const h = this._pipHandlers;
            if (h) {
                document.removeEventListener('mousemove', h.onMouseMove);
                document.removeEventListener('mouseout', h.onMouseOut);
                document.removeEventListener('mousedown', h.onMouseDown, true);
                for (const t of ['pointerdown', 'pointerup', 'mouseup', 'click']) {
                    document.removeEventListener(t, h.onSwallow, true);
                }
                document.removeEventListener('dblclick', h.onDblClick, true);
                this.events.off(this, 'pause', h.onPauseState);
                this.events.off(this, 'unpause', h.onPauseState);
                this.events.off(this, 'playing', h.onPauseState);
                this._pipHandlers = undefined;
            }
            document.documentElement.classList.remove('jfn-pip');
            overlay.remove();
        }

        _pipShowOverlay() {
            if (!this._pipOverlay) return;
            this._pipOverlay.classList.add('jfnPipVisible');
            if (this._pipHideTimer) clearTimeout(this._pipHideTimer);
            this._pipHideTimer = setTimeout(() => this._pipHideOverlay(), 2000);
        }

        _pipHideOverlay() {
            if (this._pipHideTimer) {
                clearTimeout(this._pipHideTimer);
                this._pipHideTimer = undefined;
            }
            if (this._pipOverlay) this._pipOverlay.classList.remove('jfnPipVisible');
        }

        _pipSeekBy(deltaMs) {
            const dur = this.duration();
            let t = (this.currentTime() || 0) + deltaMs;
            t = Math.max(0, dur ? Math.min(t, dur) : t);
            this._pipSeekTo(t);
        }

        _pipSeekTo(ms) {
            if (this.playbackManager?.seekMs) this.playbackManager.seekMs(ms);
            else this.currentTime(ms);
        }

        _pipUpdatePlayPause() {
            if (!this._pipEls) return;
            this._pipEls.playPause.innerHTML = this.paused() ? PIP_ICONS.play : PIP_ICONS.pause;
        }

        _pipUpdateProgress() {
            const els = this._pipEls;
            if (!els) return;
            const dur = this.duration() || 0;
            const t = this.currentTime() || 0;
            els.fill.style.width = dur ? `${Math.min(100, (t / dur) * 100)}%` : '0%';
            els.elapsed.textContent = formatPipTime(t);
            els.remaining.textContent = '-' + formatPipTime(Math.max(0, dur - t));
        }
        isPictureInPictureEnabled() { return this._pipEnabled; }
        isAirPlayEnabled() { return false; }
        setAirPlayEnabled() {}
        setBrightness() {}
        getBrightness() { return 100; }

        togglePictureInPicture() { this.setPictureInPictureEnabled(!this._pipEnabled); }
        toggleAirPlay() {}
        getStats() { return Promise.resolve({ categories: [] }); }
        getSupportedAspectRatios() {
            return [
                { id: 'auto',  name: this.globalize.translate('Auto') },
                { id: 'cover', name: this.globalize.translate('AspectRatioCover') },
                { id: 'fill',  name: this.globalize.translate('AspectRatioFill') }
            ];
        }
        getAspectRatio() {
            const aspectRatio = typeof this.appSettings.aspectRatio === 'function'
                ? this.appSettings.aspectRatio()
                // Support jellyfin-web v10.10.7
                : this._currentAspectRatio;

            return aspectRatio || 'auto';
        }
        setAspectRatio(value) {
            if (typeof this.appSettings.aspectRatio === 'function') {
                this.appSettings.aspectRatio(value);
            } else {
                // Support jellyfin-web v10.10.7
                this._currentAspectRatio = value;
            }
            window.api.player.setAspectMode(value);
        }
    }

    window._mpvVideoPlayer = mpvVideoPlayer;
    console.debug('[Media] mpvVideoPlayer class installed');
})();
