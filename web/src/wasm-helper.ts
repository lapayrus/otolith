// Helper thread for the opt-in threaded wasm build: the same module on the shared
// memory, its own stack and thread-local storage; runs its share of each parallel step.
interface HelperInit {
  module: WebAssembly.Module;
  memory: WebAssembly.Memory;
  ctl: Int32Array;
  top: number;
  tls: number;
  spin: number;
}

interface MtExports extends WebAssembly.Exports {
  __stack_pointer: WebAssembly.Global;
  __wasm_init_tls: (tls: number) => void;
  tinyasr_web_task: (task: number, ctx: number, i: number) => void;
}

const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (ev: MessageEvent<HelperInit>) => {
  const init = ev.data;
  const instance = new WebAssembly.Instance(init.module, {
    env: {
      memory: init.memory,
      now: () => performance.now() / 1000,
      host_read: () => 0,
      parallel_for: () => {
        throw new Error("nested parallel step");
      },
    },
  });
  const exports = instance.exports as MtExports;
  exports.__stack_pointer.value = init.top;
  exports.__wasm_init_tls(init.tls);
  scope.postMessage("up");

  const ctl = init.ctl;
  const runTask = exports.tinyasr_web_task;
  let seen = 0;
  for (;;) {
    for (let k = 0; Atomics.load(ctl, 0) === seen; k++) {
      if (k > init.spin) Atomics.wait(ctl, 0, seen);
    }
    seen = Atomics.load(ctl, 0);
    const n = ctl[1]!;
    const task = ctl[4]!;
    const ctx = ctl[5]!;
    if (Atomics.load(ctl, 6) === 0) {
      for (;;) {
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
