// src/wasm-helper.ts
var scope = self;
scope.onmessage = (ev) => {
  const init = ev.data;
  const instance = new WebAssembly.Instance(init.module, {
    env: {
      memory: init.memory,
      now: () => performance.now() / 1e3,
      host_read: () => 0,
      parallel_for: () => {
        throw new Error("nested parallel step");
      }
    }
  });
  const exports = instance.exports;
  exports.__stack_pointer.value = init.top;
  exports.__wasm_init_tls(init.tls);
  scope.postMessage("up");
  const ctl = init.ctl;
  const runTask = exports.tinyasr_web_task;
  let seen = 0;
  for (; ; ) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) {
      if (k > init.spin) Atomics.wait(ctl, 0, seen);
    }
    seen = Atomics.load(ctl, 0);
    const n = ctl[1];
    const task = ctl[4];
    const ctx = ctl[5];
    if (Atomics.load(ctl, 6) === 0) {
      for (; ; ) {
        const i = Atomics.add(ctl, 2, 1);
        if (i >= n) break;
        try {
          runTask(task, ctx, i);
        } catch {
          Atomics.store(ctl, 6, 1);
          break;
        }
        if (Atomics.load(ctl, 6) !== 0) break;
      }
    }
    Atomics.add(ctl, 3, 1);
    Atomics.notify(ctl, 3);
  }
};
//# sourceMappingURL=wasm-helper.js.map
