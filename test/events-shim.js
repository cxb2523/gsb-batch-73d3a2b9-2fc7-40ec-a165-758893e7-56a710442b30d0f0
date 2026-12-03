// Browser ESM replacement for the node 'events' module (test build only).
class EventEmitter {
    constructor() {
        this._events = Object.create(null);
    }
    on(type, fn) {
        (this._events[type] = this._events[type] || []).push(fn);
        return this;
    }
    addListener(type, fn) {
        return this.on(type, fn);
    }
    once(type, fn) {
        const wrap = (...args) => {
            this.removeListener(type, wrap);
            fn(...args);
        };
        wrap.__fn = fn;
        return this.on(type, wrap);
    }
    removeListener(type, fn) {
        const list = this._events[type];
        if (!list) {
            return this;
        }
        this._events[type] = list.filter(f => f !== fn && f.__fn !== fn);
        return this;
    }
    removeAllListeners(type) {
        if (type) {
            this._events[type] = [];
        } else {
            this._events = Object.create(null);
        }
        return this;
    }
    emit(type, ...args) {
        const list = this._events[type];
        if (list) {
            list.slice().forEach(fn => fn.apply(this, args));
        }
        return !!(list && list.length);
    }
    listenerCount(type) {
        return (this._events[type] || []).length;
    }
}

export default {EventEmitter};
export {EventEmitter};
