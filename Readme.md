# fix-pico8-ios-sound

Fix sound when playing PICO-8 games on iOS

## Motivation

[PICO-8](https://www.lexaloffle.com/pico-8.php) is a game creation tool that allows you to export your game as JavaScript for browser play. While this works beautifully on desktop browsers, it doesn't work as well on iOS Safari, where sound doesn't work.\* This is a darn shame, because playing a PICO-8 game on iOS is otherwise extremely slick – try [Dennis Treder's pico8_html_template](https://github.com/headjump/pico8_html_template) on an iPhone for a demonstration.

It turns out that sound doesn't work because iOS mutes Web Audio until the user interacts with the page. As a workaround, [Paul Bakaus](https://paulbakaus.com/tutorials/html5/web-audio-on-ios/) recommends adding a "tap to play" button to your game. The script provided by this repo demonstrates how to do so. You should use the script as a starting point for your own "tap to play" customization.

\* _I don't own any Android devices, so I can't say anything about Android._

## Install

Download the script to the same directory as your game's exported HTML and JavaScript file.

```bash
curl https://raw.githubusercontent.com/nucleartide/fix-pico8-ios-sound/master/fix-pico8-ios-sound.js --output fix-pico8-ios-sound.js
```

(You can also visit the link, right-click, and save.)

Then, in your exported HTML file, locate the `<script>` tag that refers to your JavaScript file. For example, if your JavaScript file is named `cart.js`, you should look for the following:

```html
<script async type="text/javascript" src="cart.js"></script>
```

Delete that line, and add a reference to `fix-pico8-ios-sound.js`:

```html
<script src="fix-pico8-ios-sound.js" data-original-file="cart.js"></script>
```

Note that the `data-original-file` attribute is required. This attribute tells the script of the original file's path, so that it can be dynamically loaded.

Now, if you open your game's HTML file in iOS Safari, you will need to tap the screen before the game loads:

<p align="center">
  <a href="https://user-images.githubusercontent.com/914228/32412008-2c3fa8de-c1c1-11e7-816b-00301a209c11.jpeg">
    <img width="300" src="https://user-images.githubusercontent.com/914228/32412008-2c3fa8de-c1c1-11e7-816b-00301a209c11.jpeg">
  </a>
</p>

## Behavior

The loader manages one explicit lifecycle: **tap → unlock audio → load game → reveal page**.

* The tap first resumes/plays a silent buffer on the (single, shared) `AudioContext`.
* The game script is loaded **only after** that unlock succeeds. If the audio
  context cannot start, the cart is not loaded at all.
* If the config is missing, audio cannot unlock, or the script fails to load or
  times out, the overlay shows a visible error and stays tappable for a retry.
* Repeated/rapid taps start exactly one attempt; extra taps are ignored while
  an attempt is in flight.
* The overlay is removed only after the cart's `Module` methods exist. Removing
  it restores the page's previous `overflow` value and detaches every listener.
* A timed-out script request is aborted before any retry, so a late response
  can never boot a second copy of the game behind the overlay.
* `window.pico8Invoke(name[, args])` is exposed so page chrome can call
  `Module` methods safely before the cart has loaded.

Optional attributes for tuning:

```html
<script src="fix-pico8-ios-sound.js"
        data-original-file="cart.js"
        data-unlock-timeout-ms="2000"
        data-load-timeout-ms="10000"></script>
```

`cart.html` in this repository shows the integration: the Reset / Pause /
Sound / Fullscreen controls route through `pico8Invoke`, so clicking them
before the game has loaded is a harmless no-op, and they call the real
`Module` methods once the cart is ready.

## Tests

`tests/` contains a headless-Chrome acceptance harness using a fake `cart.js`
and a mock `AudioContext`. It needs Node.js and Chrome (or Edge).

```bash
node tests/run-tests.js        # fake cart: success / failures / repeat clicks
node tests/smoke-real-cart.js  # boots the real cart.js with a mock AudioContext
```

## Feedback, improvements, comments

Feel free to open an [issue](https://github.com/nucleartide/fix-pico8-ios-sound/issues/new)!

---

> <a href="https://twitter.com/nucleartide">
>   <img width="100" src="https://user-images.githubusercontent.com/914228/32412070-c4ca8fa0-c1c2-11e7-93c7-e39e46c1fcb4.png">
> </a>
> <br><br>
>
> GitHub [@nucleartide](https://github.com/nucleartide) · Twitter [@nucleartide](https://twitter.com/nucleartide)
