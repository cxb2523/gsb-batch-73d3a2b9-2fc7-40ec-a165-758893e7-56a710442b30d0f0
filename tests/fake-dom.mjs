/**
 * Minimal DOM stand-in for the Controller, which reads/writes a handful
 * of elements and classes. Only the API touched by Controller.changeRow,
 * updateCursor, updatePlayingState and alert handling is implemented.
 */

class ClassList {
    constructor() {
        this._set = new Set();
    }

    add(...names) {
        names.forEach(n => this._set.add(n));
    }

    remove(...names) {
        names.forEach(n => this._set.delete(n));
    }

    contains(name) {
        return this._set.has(name);
    }

    toggle(name) {
        if (this._set.has(name)) {
            this._set.delete(name);
        } else {
            this._set.add(name);
        }
    }
}

class Element {
    constructor(tagName = "div") {
        this.tagName = tagName.toUpperCase();
        this.className = "";
        this.id = "";
        this.classList = new ClassList();
        this.children = [];
        this.parentNode = null;
        this._innerHTML = "";
        this.textContent = "";
        this._attrs = {};
        this.offsetWidth = 100;
        this.offsetHeight = 100;
        this.width = 100;
        this.height = 100;
        this.style = {};
        this.onclick = null;
        this.onchange = null;
        this.value = "";
        this.checked = false;
        this.selectedIndex = 0;
        this.dataset = {};
        this._listeners = {};
    }

    get innerHTML() {
        return this._innerHTML;
    }

    set innerHTML(value) {
        this._innerHTML = value;
        // like the real DOM, replacing innerHTML drops all children
        this.children.forEach(c => {
            c.parentNode = null;
        });
        this.children = [];
    }

    addEventListener(type, handler) {
        if (!this._listeners[type]) {
            this._listeners[type] = [];
        }
        this._listeners[type].push(handler);
    }

    removeEventListener(type, handler) {
        if (this._listeners[type]) {
            this._listeners[type] = this._listeners[type].filter(h => h !== handler);
        }
    }

    appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
    }

    removeChild(child) {
        const i = this.children.indexOf(child);
        if (i >= 0) {
            this.children.splice(i, 1);
            child.parentNode = null;
        }
        return child;
    }

    querySelectorAll(selector) {
        const out = [];
        const visit = node => {
            node.children.forEach(c => {
                if (matches(c, selector)) {
                    out.push(c);
                }
                visit(c);
            });
        };
        visit(this);
        return out;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    getContext() {
        return {
            fillStyle: "",
            strokeStyle: "",
            lineWidth: 0,
            fillRect: () => {},
            beginPath: () => {},
            arc: () => {},
            fill: () => {},
            stroke: () => {}
        };
    }

    setAttribute(name, value) {
        this._attrs[name] = value;
    }

    getAttribute(name) {
        return this._attrs[name];
    }
}

function matches(node, selector) {
    if (!selector) {
        return false;
    }
    if (selector.startsWith("#")) {
        return node.id === selector.slice(1);
    }
    if (selector.startsWith(".")) {
        const cls = selector.slice(1);
        return node.classList.contains(cls) ||
            node.className.split(" ").includes(cls);
    }
    return node.tagName === selector.toUpperCase();
}

function selectorClassMatches(node, selector) {
    // only class selectors are needed by the walking querySelectorAll
    if (!selector.startsWith(".")) {
        return false;
    }
    const cls = selector.slice(1);
    return node.classList.contains(cls) ||
        node.className.split(" ").includes(cls);
}

/**
 * Builds the subset of the app's HTML that the Controller binds to.
 */
export function installFakeDom(target = globalThis) {
    const ids = [
        "app-container",
        "external-container",
        "app-container-inner",
        "galaxy-name-container",
        "galaxy-name",
        "alert-container",
        "save-galaxy",
        "load-galaxy",
        "new-sequence",
        "delete-sequence",
        "fx-settings",
        "motion-parameters-settings",
        "grid-view-container-top",
        "grid-view-container-center",
        "drum-sequence-universes-container",
        "drum-sequence-container",
        "gravity-canvas"
    ];

    const byId = {};
    ids.forEach(id => {
        const el = new Element("div");
        el.id = id;
        byId[id] = el;
    });

    const makeByClass = (name, tagName = "div") => {
        const el = new Element(tagName);
        el.className = name;
        el.classList.add(name);
        return el;
    };

    const body = new Element("body");
    const sandwichMenu = makeByClass("sandwich-menu");
    byId["app-container"].appendChild(sandwichMenu);

    const bpmValue = makeByClass("bpm-value", "span");
    const bpmContainer = makeByClass("bpm-container");
    bpmContainer.appendChild(bpmValue);
    const playButton = makeByClass("play-button", "i");
    const stopButton = makeByClass("stop-button", "i");
    stopButton.classList.add("stop-button-active");

    const rowCounter = makeByClass("row-counter");
    rowCounter.appendChild(makeByClass("row-counter-block"));
    const signature = makeByClass("drum-sequence-signature");

    const navIconUniverse = makeByClass("nav-icon-universe", "i");
    const backIconUniverse = makeByClass("back-icon-universe", "i");
    navIconUniverse.classList.add("hidden");
    backIconUniverse.classList.add("hidden");

    const selectors = {
        ".bpm-value": bpmValue,
        ".bpm-container": bpmContainer,
        ".play-button": playButton,
        ".stop-button": stopButton,
        ".sandwich-menu": sandwichMenu,
        ".row-counter": rowCounter,
        ".drum-sequence-signature": signature,
        ".nav-icon-universe": navIconUniverse,
        ".back-icon-universe": backIconUniverse
    };

    // explicit element references used by the Controller
    const sequenceView = byId["drum-sequence-universes-container"];
    sequenceView.className = "drum-sequence-universes-container";

    const document = {
        body,
        createElement: tag => new Element(tag),
        querySelector: selector => {
            if (selector.startsWith("#")) {
                return byId[selector.slice(1)] || null;
            }
            return selectors[selector] || null;
        },
        querySelectorAll: selector => {
            const all = [];
            const collect = node => {
                node.children.forEach(c => {
                    if (selectorClassMatches(c, selector)) {
                        all.push(c);
                    }
                    collect(c);
                });
            };
            collect(byId["app-container"]);
            if (selector === ".nav-icon") {
                return all.concat([makeByClass("nav-icon", "i")]);
            }
            return all;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        getElementById: id => byId[id] || null
    };

    // the Controller expects #drum-sequence-universes-container to be a
    // dedicated node, but the real markup nests it inside
    // #drum-sequence-container
    byId["drum-sequence-container"].appendChild(sequenceView);
    byId["grid-view-container-center"].appendChild(rowCounter);
    byId["grid-view-container-center"].appendChild(byId["drum-sequence-container"]);

    const window = {
        requestAnimationFrame: () => 0,
        innerWidth: 1200,
        innerHeight: 800
    };

    target.document = document;
    target.window = window;

    return { document, window, byId };
}
