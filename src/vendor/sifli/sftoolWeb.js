// Generated wasm-bindgen glue from OpenSiFli/SiFli-Wiki (b6b29b8ef65ef9bbc63f78b24a7407b95a891346).
let h;
const ut =
  typeof TextDecoder < "u"
    ? new TextDecoder("utf-8", { ignoreBOM: !0, fatal: !0 })
    : {
        decode: () => {
          throw Error("TextDecoder not available");
        },
      };
typeof TextDecoder < "u" && ut.decode();
let ce = null;
function te() {
  return (
    (ce === null || ce.byteLength === 0) &&
      (ce = new Uint8Array(h.memory.buffer)),
    ce
  );
}
function K(e, t) {
  return ((e = e >>> 0), ut.decode(te().subarray(e, e + t)));
}
function j(e, t) {
  return ((e = e >>> 0), te().subarray(e / 1, e / 1 + t));
}
let N = 0;
function he(e, t) {
  const r = t(e.length * 1, 1) >>> 0;
  return (te().set(e, r / 1), (N = e.length), r);
}
function pe(e) {
  const t = h.__wbindgen_export_0.get(e);
  return (h.__externref_table_dealloc(e), t);
}
const ge =
    typeof TextEncoder < "u"
      ? new TextEncoder("utf-8")
      : {
          encode: () => {
            throw Error("TextEncoder not available");
          },
        },
  Wt =
    typeof ge.encodeInto == "function"
      ? function (e, t) {
          return ge.encodeInto(e, t);
        }
      : function (e, t) {
          const r = ge.encode(e);
          return (t.set(r), { read: e.length, written: r.length });
        };
function Je(e, t, r) {
  if (r === void 0) {
    const c = ge.encode(e),
      l = t(c.length, 1) >>> 0;
    return (
      te()
        .subarray(l, l + c.length)
        .set(c),
      (N = c.length),
      l
    );
  }
  let n = e.length,
    i = t(n, 1) >>> 0;
  const o = te();
  let a = 0;
  for (; a < n; a++) {
    const c = e.charCodeAt(a);
    if (c > 127) break;
    o[i + a] = c;
  }
  if (a !== n) {
    (a !== 0 && (e = e.slice(a)),
      (i = r(i, n, (n = a + e.length * 3), 1) >>> 0));
    const c = te().subarray(i + a, i + n),
      l = Wt(e, c);
    ((a += l.written), (i = r(i, n, a, 1) >>> 0));
  }
  return ((N = a), i);
}
const Ye =
  typeof FinalizationRegistry > "u"
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry((e) =>
        h.__wbg_sf32lb52protocol_free(e >>> 0, 1),
      );
class jt {
  __destroy_into_raw() {
    const t = this.__wbg_ptr;
    return ((this.__wbg_ptr = 0), Ye.unregister(this), t);
  }
  free() {
    const t = this.__destroy_into_raw();
    h.__wbg_sf32lb52protocol_free(t, 0);
  }
  exit_frame() {
    const t = h.sf32lb52protocol_exit_frame(this.__wbg_ptr);
    var r = j(t[0], t[1]).slice();
    return (h.__wbindgen_free(t[0], t[1] * 1, 1), r);
  }
  decode_word(t) {
    const r = he(t, h.__wbindgen_malloc),
      n = N,
      i = h.sf32lb52protocol_decode_word(this.__wbg_ptr, r, n);
    if (i[2]) throw pe(i[1]);
    return i[0] >>> 0;
  }
  enter_frame() {
    const t = h.sf32lb52protocol_enter_frame(this.__wbg_ptr);
    var r = j(t[0], t[1]).slice();
    return (h.__wbindgen_free(t[0], t[1] * 1, 1), r);
  }
  loader_kind() {
    return h.sf32lb52protocol_loader_kind(this.__wbg_ptr);
  }
  reset_parser() {
    h.sf32lb52protocol_reset_parser(this.__wbg_ptr);
  }
  signature_key() {
    const t = h.sf32lb52protocol_signature_key(this.__wbg_ptr);
    var r = j(t[0], t[1]).slice();
    return (h.__wbindgen_free(t[0], t[1] * 1, 1), r);
  }
  write_command(t, r) {
    let n, i;
    try {
      const o = h.sf32lb52protocol_write_command(this.__wbg_ptr, t, r);
      return ((n = o[0]), (i = o[1]), K(o[0], o[1]));
    } finally {
      h.__wbindgen_free(n, i, 1);
    }
  }
  verify_command(t, r, n) {
    let i, o;
    try {
      const a = h.sf32lb52protocol_verify_command(this.__wbg_ptr, t, r, n);
      return ((i = a[0]), (o = a[1]), K(a[0], a[1]));
    } finally {
      h.__wbindgen_free(i, o, 1);
    }
  }
  needs_gpio_init() {
    return h.sf32lb52protocol_needs_gpio_init(this.__wbg_ptr) !== 0;
  }
  erase_all_command(t) {
    let r, n;
    try {
      const i = h.sf32lb52protocol_erase_all_command(this.__wbg_ptr, t);
      return ((r = i[0]), (n = i[1]), K(i[0], i[1]));
    } finally {
      h.__wbindgen_free(r, n, 1);
    }
  }
  memory_read_frame(t, r) {
    const n = h.sf32lb52protocol_memory_read_frame(this.__wbg_ptr, t, r);
    var i = j(n[0], n[1]).slice();
    return (h.__wbindgen_free(n[0], n[1] * 1, 1), i);
  }
  stub_load_address() {
    return h.sf32lb52protocol_stub_load_address(this.__wbg_ptr) >>> 0;
  }
  memory_write_frame(t, r) {
    const n = he(r, h.__wbindgen_malloc),
      i = N,
      o = h.sf32lb52protocol_memory_write_frame(this.__wbg_ptr, t, n, i);
    if (o[3]) throw pe(o[2]);
    var a = j(o[0], o[1]).slice();
    return (h.__wbindgen_free(o[0], o[1] * 1, 1), a);
  }
  next_response_kind() {
    const t = h.sf32lb52protocol_next_response_kind(this.__wbg_ptr);
    if (t[2]) throw pe(t[1]);
    return t[0];
  }
  soft_reset_command() {
    let t, r;
    try {
      const n = h.sf32lb52protocol_soft_reset_command(this.__wbg_ptr);
      return ((t = n[0]), (r = n[1]), K(n[0], n[1]));
    } finally {
      h.__wbindgen_free(t, r, 1);
    }
  }
  write_erase_command(t, r) {
    let n, i;
    try {
      const o = h.sf32lb52protocol_write_erase_command(this.__wbg_ptr, t, r);
      return ((n = o[0]), (i = o[1]), K(o[0], o[1]));
    } finally {
      h.__wbindgen_free(n, i, 1);
    }
  }
  take_memory_read_data() {
    const t = h.sf32lb52protocol_take_memory_read_data(this.__wbg_ptr);
    var r = j(t[0], t[1]).slice();
    return (h.__wbindgen_free(t[0], t[1] * 1, 1), r);
  }
  constructor() {
    const t = h.sf32lb52protocol_new();
    return (
      (this.__wbg_ptr = t >>> 0),
      Ye.register(this, this.__wbg_ptr, this),
      this
    );
  }
  stub() {
    const t = h.sf32lb52protocol_stub(this.__wbg_ptr);
    var r = j(t[0], t[1]).slice();
    return (h.__wbindgen_free(t[0], t[1] * 1, 1), r);
  }
  crc32(t) {
    const r = he(t, h.__wbindgen_malloc),
      n = N;
    return h.sf32lb52protocol_crc32(this.__wbg_ptr, r, n) >>> 0;
  }
  is_sd() {
    return h.sf32lb52protocol_is_sd(this.__wbg_ptr) !== 0;
  }
  push_rx(t) {
    const r = he(t, h.__wbindgen_malloc),
      n = N;
    h.sf32lb52protocol_push_rx(this.__wbg_ptr, r, n);
  }
  configure(t, r) {
    const n = Je(t, h.__wbindgen_malloc, h.__wbindgen_realloc),
      i = N,
      o = Je(r, h.__wbindgen_malloc, h.__wbindgen_realloc),
      a = N,
      c = h.sf32lb52protocol_configure(this.__wbg_ptr, n, i, o, a);
    if (c[1]) throw pe(c[0]);
  }
}
async function Kt(e, t) {
  if (typeof Response == "function" && e instanceof Response) {
    if (typeof WebAssembly.instantiateStreaming == "function")
      try {
        return await WebAssembly.instantiateStreaming(e, t);
      } catch (n) {
        if (e.headers.get("Content-Type") != "application/wasm")
          console.warn(
            "`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n",
            n,
          );
        else throw n;
      }
    const r = await e.arrayBuffer();
    return await WebAssembly.instantiate(r, t);
  } else {
    const r = await WebAssembly.instantiate(e, t);
    return r instanceof WebAssembly.Instance ? { instance: r, module: e } : r;
  }
}
function Ht() {
  const e = {};
  return (
    (e.wbg = {}),
    (e.wbg.__wbindgen_init_externref_table = function () {
      const t = h.__wbindgen_export_0,
        r = t.grow(4);
      (t.set(0, void 0),
        t.set(r + 0, void 0),
        t.set(r + 1, null),
        t.set(r + 2, !0),
        t.set(r + 3, !1));
    }),
    (e.wbg.__wbindgen_string_new = function (t, r) {
      return K(t, r);
    }),
    (e.wbg.__wbindgen_throw = function (t, r) {
      throw new Error(K(t, r));
    }),
    e
  );
}
function Vt(e, t) {
  return (
    (h = e.exports),
    (dt.__wbindgen_wasm_module = t),
    (ce = null),
    h.__wbindgen_start(),
    h
  );
}
async function dt(e) {
  if (h !== void 0) return h;
  (typeof e < "u" &&
    (Object.getPrototypeOf(e) === Object.prototype
      ? ({ module_or_path: e } = e)
      : console.warn(
          "using deprecated parameters for the initialization function; pass a single object instead",
        )),
    typeof e > "u" && (e = new URL("./sftool_web_bg.wasm", import.meta.url)));
  const t = Ht();
  (typeof e == "string" ||
    (typeof Request == "function" && e instanceof Request) ||
    (typeof URL == "function" && e instanceof URL)) &&
    (e = fetch(e));
  const { instance: r, module: n } = await Kt(await e, t);
  return Vt(r, n);
}
export { dt as init, jt as Sf32Protocol };
