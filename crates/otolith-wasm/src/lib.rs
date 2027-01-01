//! tinyasr for the browser: the C API of the crate (tinyasr_load, tinyasr_session_*, tinyasr_file_*) plus buffers that
//! JavaScript can fill (audio, model bytes, NUL-terminated strings).
#![allow(unsafe_code)]

pub use tinyasr;

/// n bytes, 16-byte aligned (f32 audio and model files fit).
#[unsafe(no_mangle)]
pub extern "C" fn tinyasr_alloc(n: usize) -> *mut u8 {
    let l = core::alloc::Layout::from_size_align(n.max(1), 16).unwrap();
    // SAFETY: the layout has a nonzero size.
    unsafe { std::alloc::alloc(l) }
}

/// # Safety
/// p came from tinyasr_alloc(n).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tinyasr_dealloc(p: *mut u8, n: usize) {
    let l = core::alloc::Layout::from_size_align(n.max(1), 16).unwrap();
    unsafe { std::alloc::dealloc(p, l) }
}

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    /// performance.now() in seconds, given by the page (imports.env.now).
    fn now() -> f64;
    /// Copies bytes [offset, offset + len) of the recognizer `.tzf` from the host
    /// into wasm memory at `dst`; returns 1 on success (imports.env.host_read).
    fn host_read(offset: usize, dst: *mut u8, len: usize) -> i32;
}

extern "C" fn clock() -> f64 {
    // SAFETY: a plain JavaScript function without arguments.
    unsafe { now() }
}

/// Writes a NUL-terminated error, cut to fit `err_len` at a character boundary.
///
/// # Safety
/// err is null or has err_len writable bytes.
unsafe fn put_err(e: &str, err: *mut core::ffi::c_char, err_len: usize) {
    if err.is_null() || err_len == 0 {
        return;
    }
    let mut n = e.len().min(err_len - 1);
    while !e.is_char_boundary(n) {
        n -= 1;
    }
    // SAFETY: err has err_len writable bytes and n < err_len.
    unsafe {
        core::ptr::copy_nonoverlapping(e.as_ptr(), err as *mut u8, n);
        *err.add(n) = 0;
    }
}

/// Load the recognizer from bytes the host supplies through `env.host_read`
/// (`read(offset, dst, len)`), tensor by tensor, instead of holding the whole raw
/// `.tzf` in wasm memory. `vad` is the Silero VAD ONNX bytes in wasm memory.
/// On failure returns null and writes the reason to `err`.
///
/// # Safety
/// vad is null or points to vad_len bytes; err is null or has err_len bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn tinyasr_load_streamed(
    asr_len: usize,
    vad: *const u8,
    vad_len: usize,
    err: *mut core::ffi::c_char,
    err_len: usize,
) -> *mut tinyasr::Models {
    let read = |offset: u64, dst: &mut [u8]| -> bool {
        if dst.is_empty() {
            return true;
        }
        let Ok(offset) = usize::try_from(offset) else {
            return false;
        };
        // SAFETY: host_read copies dst.len() bytes into dst when offset is in range.
        unsafe { host_read(offset, dst.as_mut_ptr(), dst.len()) != 0 }
    };
    // SAFETY: caller guarantees vad points to vad_len bytes (or is null).
    let vad = if vad.is_null() {
        &[][..]
    } else {
        unsafe { core::slice::from_raw_parts(vad, vad_len) }
    };
    match tinyasr::Models::load_with_reader(asr_len as u64, &read, vad) {
        Ok(models) => Box::into_raw(Box::new(models)),
        Err(e) => {
            // SAFETY: err is null or has err_len bytes.
            unsafe { put_err(e, err, err_len) };
            core::ptr::null_mut()
        }
    }
}

/// The clock to pass to tinyasr_session_new (a function pointer: its table index in wasm).
#[unsafe(no_mangle)]
pub extern "C" fn tinyasr_clock() -> extern "C" fn() -> f64 {
    clock
}

/// Threads (the build with atomics, `tinyasr-mt.wasm`): the page's Web Workers run the same module on the shared
/// memory, each with its own stack and thread-local storage; tinyasr's steps go to them through the host parallel-for
/// of the C API (tinyasr_set_parallel_for).
#[cfg(target_feature = "atomics")]
mod threads {
    use core::ffi::c_void;

    /// tinyasr.h: void task(void *ctx, size_t i).
    type Task = unsafe extern "C" fn(ctx: *mut c_void, i: usize);

    #[link(wasm_import_module = "env")]
    unsafe extern "C" {
        /// The page's parallel-for: task(ctx, i) for every i in 0..n on its workers and this thread (task: its table
        /// index), returning once all have run.
        fn parallel_for(n: usize, task: usize, ctx: *mut c_void);
    }

    unsafe extern "C" fn host(_user: *mut c_void, n: usize, task: Task, ctx: *mut c_void) {
        // SAFETY: the page runs every task and returns only when all are done, while ctx is alive.
        unsafe { parallel_for(n, task as usize, ctx) }
    }

    /// The parallel-for to pass to tinyasr_set_parallel_for.
    #[unsafe(no_mangle)]
    pub extern "C" fn tinyasr_web_parallel_for()
    -> unsafe extern "C" fn(*mut c_void, usize, Task, *mut c_void) {
        host
    }

    /// A worker's share of a step: task(ctx, i) (task, ctx: as parallel_for got them).
    ///
    /// # Safety
    /// task and ctx came from a parallel_for that has not returned yet.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn tinyasr_web_task(task: usize, ctx: *mut c_void, i: usize) {
        // SAFETY: task is the table index of a Task (above).
        let task: Task = unsafe { core::mem::transmute::<usize, Task>(task) };
        unsafe { task(ctx, i) }
    }
}
