/* Minimal AbortController / AbortSignal polyfill for old browsers (Android 4.x / Chrome 30) */
(function (global) {
  if (!global || typeof global.AbortController !== 'undefined') return;
  function AbortSignal() {
    this.aborted = false;
    this.onabort = null;
    this._listeners = [];
  }
  AbortSignal.prototype.addEventListener = function (type, fn) {
    if (type === 'abort' && typeof fn === 'function') this._listeners.push(fn);
  };
  AbortSignal.prototype.removeEventListener = function (type, fn) {
    if (type !== 'abort') return;
    var idx = this._listeners.indexOf(fn);
    if (idx !== -1) this._listeners.splice(idx, 1);
  };
  function AbortController() {
    this.signal = new AbortSignal();
  }
  AbortController.prototype.abort = function () {
    var signal = this.signal;
    if (signal.aborted) return;
    signal.aborted = true;
    var evt = { type: 'abort', target: signal, currentTarget: signal };
    try { if (typeof signal.onabort === 'function') signal.onabort(evt); } catch (e) {}
    var listeners = signal._listeners.slice();
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i].call(signal, evt); } catch (e) {}
    }
  };
  global.AbortController = AbortController;
  global.AbortSignal = AbortSignal;
})(typeof window !== 'undefined' ? window : this);
