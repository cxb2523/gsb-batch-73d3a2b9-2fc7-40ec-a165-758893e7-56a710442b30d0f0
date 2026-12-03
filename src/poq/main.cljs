(ns poq.main
  (:require
    [shadow.resource :as rc]
    [reagent.core :as r]
    [reagent.dom :as rdom]
    [alandipert.storage-atom :refer [local-storage]]
    [dopeloop.main :refer [audio-context
                           seamless-loop-audio-buffer!
                           stop-source!
                           get-loop-position
                           manage-audio-context-ios
                           poll-device-volume on-ios?
                           lock-screen-orientation
                           on-device-ready
                           wake-screen-lock]]))

(def initial-state {:bpm 90 ; persisted
                    :swing 0 ; persisted
                    :playing false
                    :device-volume 1
                    :taps []
                    :audio-source nil
                    :context nil
                    :show-menu false
                    :playback-position nil})

(def bpm-range [60 240])
(def swing-range [0 75])

;; Coalescing window for high-frequency slider updates. While a slider is
;; dragged the atom value (and persisted setting) updates on every event, but
;; the expensive "rebuild buffer + swap source" chain only runs once after the
;; stream goes quiet or immediately on release.
(def slider-coalesce-ms 80)

(def local-storage-keys [:bpm :swing])

(def buttons {:play (rc/inline "sprites/button-play.svg")
              :stop (rc/inline "sprites/button-stop.svg")
              :bars (rc/inline "sprites/bars.svg")
              :exex (rc/inline "sprites/times.svg")})

(defonce state (local-storage (r/atom initial-state)
                              :pocketsync-settings
                              (fn [*state]
                                (select-keys *state local-storage-keys))
                              (fn [*state]
                                (merge initial-state *state))))

;; Live audio handles live outside the Reagent atom so that swapping a source
;; (which happens on every parameter commit) does not trigger a component
;; re-render by itself. This session is owned by the play/stop state machine
;; and is fully reset on every stop.
(defonce audio-session
  (atom {:context nil          ; the single AudioContext for the current play session
         :source nil           ; the currently sounding BufferSourceNode
         :buffer nil           ; the buffer the current source plays
         :built-key nil        ; [bpm swing] the current buffer was built from
         :rebuild-timer nil    ; pending coalesced rebuild timeout id
         :generation 0}))

;; Cumulative counters for console/automated verification. They survive
;; play/stop cycles so a test can assert context/source lifecycle.
(defonce audio-stats
  (atom {:contexts-created 0
         :contexts-closed 0
         :buffers-built 0
         :sources-swapped 0
         :sources-stopped 0
         :rebuilds-coalesced 0}))

(defn reset-audio-session! []
  (reset! audio-session
          {:context nil :source nil :buffer nil
           :built-key nil :rebuild-timer nil :generation 0}))

; *** non-mutating functions *** ;

(defn average [coll]
  (/ (reduce + coll) (count coll)))

(defn new-tap [*state]
  (let [taps (-> *state :taps)
        bpm (-> *state :bpm)
        taps (if (seq? taps) taps [])
        now (.getTime (js/Date.))
        taps (conj (if (seq? taps) taps []) now)
        taps (filter #(> % (- now 3000)) taps)
        tap-threshold (> (count taps) 3)
        tap-diffs (reduce
                    (fn [[last-tap accum] tap]
                      [tap
                       (if (= last-tap tap)
                         accum
                         (conj accum (- last-tap tap)))])
                    [now []]
                    taps)
        avg-tap-length (average (second tap-diffs))
        bpm (if tap-threshold
              (int (/ 60000 avg-tap-length))
              bpm)]
    (assoc *state :bpm bpm :taps taps)))


(defn get-bpm [*state]
  (-> *state :bpm int (min (last bpm-range)) (max (first bpm-range))))

(defn get-swing [*state]
  (-> *state :swing int (min (last swing-range)) (max (first swing-range))))

(defn current-param-key [*state]
  [(get-bpm *state) (get-swing *state)])

; *** audio primitives (all defensive: rapid toggles must never throw) *** ;

(defn create-context! []
  (try
    (let [context (audio-context.)]
      (swap! audio-stats update :contexts-created inc)
      context)
    (catch :default e
      (js/console.error "PocketSync: could not create AudioContext" e)
      nil)))

(defn stop-source-safe! [source]
  (when source
    (try
      (stop-source! source)
      (swap! audio-stats update :sources-stopped inc)
      nil
      (catch :default e
        ;; A source whose context was already closed/stopped can reject here;
        ;; teardown must still complete and never leak into a click handler.
        (js/console.warn "PocketSync: stop source failed" e)
        nil))))

(defn close-context-safe! [context]
  (when context
    (try
      (if (= (aget context "state") "closed")
        nil
        (do
          (swap! audio-stats update :contexts-closed inc)
          (let [result (.close context)]
            ;; close() returns a Promise in modern browsers; swallow rejections.
            (when (and result (aget result "catch"))
              (.catch result (fn [_] nil))))))
      (catch :default e
        (js/console.warn "PocketSync: close AudioContext failed" e)
        nil))))

; *** buffer construction / source swapping *** ;

(defn build-click-buffer! [context bpm swing]
  ;; Same sync-pattern math as the original implementation; bpm/swing are
  ;; already clamped to the supported ranges by the callers.
  (let [beat-seconds (/ (/ 60 bpm) 2)
        beats 2
        sample-rate (aget context "sampleRate")
        frames-per-beat (int (* beat-seconds sample-rate))
        frame-count (* beats frames-per-beat)
        swing-frames (-> swing (/ 100) (* frames-per-beat))
        buffer (.createBuffer context 2 frame-count sample-rate)]
    (let [array-buffer (.getChannelData buffer 0)]
      (doseq [beat (range beats) i (range frames-per-beat)]
        (aset array-buffer
              (+ i (* beat frames-per-beat))
              (if
                (if (= (mod beat 2) 0)
                  (< i 882)
                  (and (< (- i swing-frames) 882)
                       (> i swing-frames)))
                1.0
                -0.01)))
      (swap! audio-stats update :buffers-built inc)
      buffer)))

(defn rebuild-click-track! [state]
  "Rebuild the click buffer from the latest clamped params and atomically
  swap the playing source. The dopeloop seamless swap starts the new source
  and then stops/disconnects the old one, so at most one source is audible.
  Rebuilds for an already-built parameter key are skipped (coalesces the
  duplicate release events that touch devices can emit)."
  (let [{:keys [context source built-key]} @audio-session
        param-key (current-param-key @state)]
    (when (and context
               (not= (aget context "state") "closed")
               (not= param-key built-key))
      (let [buffer (build-click-buffer! context (first param-key) (second param-key))
            new-source (seamless-loop-audio-buffer! context buffer source)]
        (swap! audio-stats update :sources-swapped inc)
        (swap! audio-session
               #(-> %
                    (assoc :buffer buffer
                           :source new-source
                           :built-key param-key)
                    (update :generation inc)))
        new-source))))

; *** high-frequency update coalescing *** ;

(defn cancel-scheduled-rebuild! []
  (when-let [timer (:rebuild-timer @audio-session)]
    (js/clearTimeout timer)
    (swap! audio-session assoc :rebuild-timer nil)))

(defn schedule-rebuild! [state]
  "Coalesce a burst of slider events into a single trailing rebuild."
  (cancel-scheduled-rebuild!)
  (swap! audio-stats update :rebuilds-coalesced inc)
  (let [timer (js/setTimeout
                (fn []
                  (swap! audio-session assoc :rebuild-timer nil)
                  (when (:playing @state)
                    (rebuild-click-track! state)))
                slider-coalesce-ms)]
    (swap! audio-session assoc :rebuild-timer timer)))

(defn commit-param-change! [state]
  "Flush a pending coalesced rebuild immediately (slider release / blur /
  discrete +/- and tap changes)."
  (cancel-scheduled-rebuild!)
  (when (:playing @state)
    (rebuild-click-track! state)))

; *** playback state machine (guarded against stale/rapid clicks) *** ;

(defn play! [state]
  ;; The button handler reads the authoritative atom, and play! itself is
  ;; idempotent: a stale React closure or a double click while already playing
  ;; must never create a second context/source.
  (when-not (:playing @state)
    (wake-screen-lock true)
    (cancel-scheduled-rebuild!)
    (reset-audio-session!)
    (let [context (create-context!)]
      (if-not context
        (do (wake-screen-lock false) nil)
        (do
          (swap! audio-session assoc :context context)
          (swap! state assoc :playing true :playback-position nil)
          ;; A context created outside a running gesture may start suspended.
          (when (= (aget context "state") "suspended")
            (try (.resume context) (catch :default _e nil)))
          (rebuild-click-track! state))))))

(defn stop! [state]
  ;; Idempotent: repeated/stale stop clicks with nothing playing are no-ops,
  ;; so we never dereference a null context and never throw from the handler.
  (when (:playing @state)
    (wake-screen-lock false)
    (cancel-scheduled-rebuild!)
    (let [{:keys [context source]} @audio-session]
      ;; Stop and release every source FIRST, then close the context. Closing
      ;; first (the old order) could make source.stop() throw and left the
      ;; state atom untouched on error.
      (stop-source-safe! source)
      (close-context-safe! context)
      (reset-audio-session!))
    ;; Clearing playback-position stops the pinger indicator immediately;
    ;; the poll tick below is gated on :playing and the live session.
    (swap! state dissoc :playing :playback-position)))

(defn toggle-playback! [state]
  (if (:playing @state) (stop! state) (play! state)))

(defn poll-playback-position! [state ms]
  ;; A single interval for the lifetime of the page. It only publishes
  ;; positions while playback is active and a live source exists; after stop
  ;; every tick is a no-op (so the indicator cannot flicker), and play!
  ;; repopulates the session so polling resumes automatically.
  (js/setInterval
    (fn []
      (try
        (let [playing (:playing @state)
              context (:context @audio-session)
              source (:source @audio-session)]
          (when (and playing context source
                     (not= (aget context "state") "closed"))
            (swap! state assoc :playback-position
                   (get-loop-position context source))))
        (catch :default _e nil)))
    ms))

(defn tap! [state]
  (let [previous-state @state
        updated-state (swap! state new-tap)]
    (when (not= updated-state previous-state)
      (commit-param-change! state))))

(defn update-val! [state k ev]
  (let [value (if (number? ev) ev (int (-> ev .-target .-value)))]
    (swap! state assoc k value)
    ;; While playing, coalesce the slider stream; while stopped the value is
    ;; still persisted by storage-atom and picked up by the next play!.
    (when (:playing @state)
      (schedule-rebuild! state))))

(defn update-loop-val! [state k update-fn]
  (swap! state update k update-fn)
  (commit-param-change! state))

; *** console / automated verification handle *** ;

(defn debug-snapshot []
  (let [session @audio-session
        stats @audio-stats]
    {:playing (:playing @state)
     :bpm (get-bpm @state)
     :swing (get-swing @state)
     :raw-bpm (:bpm @state)
     :raw-swing (:swing @state)
     :playback-position (:playback-position @state)
     :context-alive (boolean (:context session))
     :source-alive (boolean (:source session))
     :rebuild-pending (boolean (:rebuild-timer session))
     :built-key (:built-key session)
     :stats stats}))

(defn debug-snapshot-js []
  (clj->js (debug-snapshot)))

(defn expose-debug-api! []
  (aset js/window "PocketSyncDebug"
        (clj->js {:snapshot debug-snapshot-js
                  :play #(play! state)
                  :stop #(stop! state)
                  :toggle #(toggle-playback! state)
                  :set-bpm #(update-val! state :bpm (int %))
                  :set-swing #(update-val! state :swing (int %))
                  :commit #(commit-param-change! state)
                  :schedule #(schedule-rebuild! state)})))

; *** components *** ;

(defn component-icon [svg]
  [:span.icon {:ref (fn [el] (when el (aset el "innerHTML" svg)))}])

(defn component-slider [state k value min-val max-val]
  (let [midpoint (/ (+ min-val max-val) 2)]
    [:label
     [:span (when (< value midpoint) {:class "right"}) (name k)]
     [:input
      {:type "range"
       :min min-val
       :max max-val
       :on-change #(update-val! state k %)
       :on-mouse-up #(commit-param-change! state)
       :on-touch-end #(commit-param-change! state)
       :on-key-up #(commit-param-change! state)
       :on-blur #(commit-param-change! state)
       :value value}]]))

(defn component-tick-tock [playback-position]
  (let [[d1 d2] playback-position]
      [:<>
       [:div#pinger {:class (when (and d1 d2 (or (< d1 0.150) (> d1 (- d2 0.025)))) "on")}]]))

(defn component-menu-toggle [state]
  [:div#menu
   [component-tick-tock (:playback-position @state)]
   [:span {:on-click #(swap! state update :show-menu not)}
    [component-icon (if (:show-menu @state) (:exex buttons) (:bars buttons))]]])

(defn component-help [state]
  [:div#help
   [:div
    [component-menu-toggle state]
    [:div
     [:p [:a {:href "https://dopeloop.ai" :target "_BLANK"} [:button "Get more apps"]]]
     [:h3 "Help"]
     [:p "Use this app with a pocket operator device."]
     [:p "Plug a 3.5mm stereo cable from this device into the left input of your pocket operator.
         The sync signal is sent over the audio cable."]
     [:p "Turn the volume all the way up on this device."]
     [:p "Set sync mode on your pocket operator to SY4 or SY5 (sync pass-through)
         using the top-right button + BPM."]
     [:p "Press play to start the sync signal."]
     (when (not (on-ios?))
       [:<>
        [:h3 "Tips"]
        [:p "Huawei phones and maybe others have a 'battery saving' mode which lowers the headphone level.
            This prevents sync from working. You can turn off this mode in your phone settings."]])
     [:h3 "Privacy"]
     [:p
      "The app does not access, collect, use, or share any of your personal data.
      We don't collect any personal information."]
     [:p [:a {:href "https://dopeloop.ai/app-privacy-policy.html"} "Full privacy policy"] "."]
     [:p [:button.ok {:on-click #(swap! state update :show-menu not)} "Ok"]]]]
   [:div]])

(defn component-inputs [state bpm swing playing device-volume]
    [:<>
     [:div#tempo.input-group
      [:button {:disabled (< (/ bpm 2) (first bpm-range))
                :on-click (fn [] (update-loop-val! state :bpm #(/ % 2)))} "½"]
      [:span.clickable {:class (when (<= bpm (first bpm-range)) "disabled")
                        :on-click #(update-loop-val! state :bpm dec)} "–"]
      [:div#bpm bpm]
      [:span.clickable {:class (when (>= bpm (last bpm-range)) "disabled")
                        :on-click #(update-loop-val! state :bpm inc)} "+"]
      [:button {:disabled (> (* bpm 2) (last bpm-range))
                :on-click (fn [] (update-loop-val! state :bpm #(* % 2)))} "2"]]
     [:div.input-group
      [component-slider state :bpm bpm (first bpm-range) (last bpm-range)]]
     [:div.input-group
      [:button#tap {:on-click #(tap! state)} "tap"]]
     [:div.input-group
      [:span.clickable {:class (when (<= swing (first swing-range)) "disabled")
                        :on-click #(update-loop-val! state :swing dec)} "–"]
      [component-slider state :swing swing (first swing-range) (last swing-range)]
      [:span.clickable {:class (when (>= swing (last swing-range)) "disabled")
                        :on-click #(update-loop-val! state :swing inc)} "+"]]
     [:div.input-group
      [:div.highlight.device-warning
       (when (< device-volume 0.9)
         "Set device volume to max for sync.")]
      [:button#play {:on-click #(toggle-playback! state)
                     :ref (fn [el]
                            (when el
                              (aset el "innerHTML" (if playing (:stop buttons) (:play buttons)))))}]]])

(defn component-main [state]
  [:div#app
   [:div
    [component-menu-toggle state]
    (let [bpm (get-bpm @state)
          swing (get-swing @state)
          playing (@state :playing)
          device-volume (@state :device-volume)]
      [component-inputs state bpm swing playing device-volume])]])

(defn component-pages [state]
  (if (:show-menu @state)
    [component-help state]
    [component-main state]))

(defn reload! {:dev/after-load true} []
  (rdom/render [component-pages state]
               (-> js/document (.querySelector "main"))))

(defn main! []
  (manage-audio-context-ios #(:context @audio-session))
  (poll-device-volume 250 #(swap! state assoc :device-volume %))
  (poll-playback-position! state 16)
  (on-device-ready #(lock-screen-orientation "portrait-primary"))
  (expose-debug-api!)
  (reload!))
