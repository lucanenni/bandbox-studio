// Web Bluetooth client for the JBL BandBox Trio/Solo control service.
// Same protocol as controls.py / preset_controls.py / effect_controls.py /
// mixer_controls.py / ControlRequest.swift, ported to JS so the whole GUI
// can run client-side with no native helper and no backend.
//
// Frame format (both write and notify):
//   00 DD <command:u16 LE> <packet_count:u8> <packet_index:u8> <len:u16 LE> <payload>
//
// Two payload shapes, confirmed against ControlRequest.swift's packet():
//   command=1 (plain GET, no value):   <feature_id:u16 LE>                       (len always 2)
//   command=2 (write / parameterized read): <feature_id:u16 LE> <value_len:u16 LE> <value bytes>
// (An earlier version of this file used the command=2 shape for everything
// and omitted the value_len field, which is why preset selection didn't
// work at first -- see git history on this branch.)
//
// Effects (feature 0x3445) and mixer (0x3400/0x3401/0x3405/0x3406) need a
// read before a write (current snapshot / current channel input), exactly
// as effect_controls.py and mixer_controls.py require -- this isn't a
// transport quirk, the device only accepts a complete, matching snapshot.
// Preset save/duplicate/rename (0x3446) need the target preset to be the
// one currently selected, same precondition as controls.py's Controls class.
// NONE of this (effects/mixer/save/duplicate/rename) has been exercised via
// webble itself yet; only preset select and the looper commands have (see
// ../re/PROTOCOL.md's "Hardware validation -- webble" table).
//
// The destructive preset operations and the onboard controls near the bottom
// of this file (music source, pitch shift, DI output, mic1/mic2
// delay-reverb-sensitivity, pickup type, STEM channels, favorite presets)
// were ported from examining the independent, MIT-licensed bandbox-stagehand
// project's hardware captures of a Trio. Since then this project's OWN
// native Swift/Python client confirmed most of them against a real Trio
// (Dec 2026, see docs/protocol.md's "Additional controls from examining
// bandbox-stagehand" and THIRD_PARTY_NOTICES.md) -- but that was over
// ControlRequest.swift, not webble, so it confirms the protocol/wire facts
// below, not this file's own code against hardware yet:
//   - Confirmed read+write (round-tripped via an independent GET readback):
//     music_source_volume, pitch_shift, di_output_location, di_direct_monitor,
//     mic1/mic2 delay+reverb, stem_ai_enabled, stem_karaoke_enabled.
//   - Confirmed read-only: usb_status, active_audio_source, mic1/mic2 sensitivity.
//   - NOT confirmed -- our unit acks these with no reply at all (empty ack,
//     a capability gap: supported_features (0x3805) is missing bit 12, the
//     STEM-AI flag, which is the leading explanation for all four): the
//     music_source_muted GET, the pickup_type GET, and the dedicated
//     stem_channel_type/stem_channel_volume GET queries (0x3083/0x3084).
//     Expect request() to time out on these, not fail some other way.
//   - BUT 0x3081/0x3082 (the stem_channel_type/volume RESPONSE features) do
//     carry live data on this unit: toggling stem_ai_enabled/
//     stem_karaoke_enabled pushes an unsolicited EVENT cascade for both, even
//     though their own GET query gets no reply. This file's notify handler
//     doesn't special-case that cascade (it's silently ignored as an
//     unmatched unsolicited push, same as any other), so it's visible only
//     in the raw log unless a future caller wires up a dedicated hook.
//   - favorite_presets' GET got the same empty-ack behavior; mic/line EQ
//     (0x31C3) remains entirely unexercised (decode-only, no verified GET
//     exists for it on any client).
//   - Destructive ops: duplicate+delete were confirmed via an inventory
//     read before/after. factory_reset was acknowledged but not meaningfully
//     testable (nothing to revert on an unmodified factory preset). discard
//     was acknowledged (the device accepted and echoed the live edit being
//     discarded) but its *effect* on content can't be verified with any read
//     this project has: getPresetDetail()/0x3444 was confirmed to always
//     serve the SAVED preset, never live/preview state, even immediately
//     after a live edit the device had just echoed accepting.

const SERVICE_UUID = "65786365-6c70-6f69-6e74-2e636f6d0000";
const WRITE_CHAR_UUID = "65786365-6c70-6f69-6e74-2e636f6d0002";
const NOTIFY_CHAR_UUID = "65786365-6c70-6f69-6e74-2e636f6d0001";

const LOOPER_ID = 0x3140; // record transport: start/stop/undo/delete
const LOOPER_PLAYBACK_ID = 0x3145; // play/pause
// Read-only looper telemetry (see ../re/PROTOCOL.md's "Looper state machine
// (read side)"): length/position share a unit that is NOT milliseconds;
// 0x3140/0x3145 above double as GETs for recording/playback state.
const LOOPER_LENGTH_ID = 0x3143;
const LOOPER_POSITION_ID = 0x3146;
const LOOPER_LAYERS_ID = 0x3148;
const LOOPER_BARS_ID = 0x3147;
const LOOPER_DURATION_ID = 0x314a; // u32; meaning unverified (always read 1333 in testing)

// One-byte enum values (see ControlRequest.swift's switch on `feature`).
const LOOPER_COMMANDS = {
  start: [LOOPER_ID, [0x01]],
  stop: [LOOPER_ID, [0x00]],
  undo: [LOOPER_ID, [0x04]],
  delete: [LOOPER_ID, [0x05]],
  play: [LOOPER_PLAYBACK_ID, [0x03]],
  pause: [LOOPER_PLAYBACK_ID, [0x02]],
};

// Effect feature 0x3445 value_layout (effect_catalog.json "wire" block):
// channel, preset_id, change, slot_id, algorithm_id, config_id, bypass, value_count, (parameter_id, float32_le)*
const EFFECT_FEATURE = 0x3445;
const EFFECT_CHANGE = { model: null /* = current model's model_change_code */, bypass: 1, parameter: 4 };
const BYPASS_ENCODING = { active: 0, bypassed: 1, omitted: 255 };

// Tuner (features 0x3100-0x3107/0x3804), ported from onboard_controls.py and
// docs/protocol.md's "Tuner session" -- found by examining JBL One 2.1.16
// and tested on a Trio via an independent BLE bridge; confirmed working from
// this repo's webble client too (see ../re/PROTOCOL.md's hardware validation
// table), still not exercised by this project's own Swift/Python code.
// Simply writing tuner_enabled does nothing; the app first claims the tuner
// page (0x3804), reads the current instrument/mode/tuning/reference, then
// enables the tuner and streams 0x3106 measurement notifications.
const TUNER_PAGE = 1; // page_in_use's page id for "tuner" (see onboard_controls.py's PAGES)
const PAGE_STATES = { not_in_use: 0, device_in_use: 1, app_in_use: 2 };
const TUNER_MODES = { auto: 0, string_1: 1, string_2: 2, string_3: 3, string_4: 4, string_5: 5, string_6: 6 };
const TUNER_INSTRUMENTS = { guitar_3_plus_3: 0, guitar_6_in_line: 1, bass_4_string: 2, ukulele: 3 };
const TUNER_TUNINGS = {
  standard: 0, drop_d: 1, full_step_down: 2, half_step_up: 3,
  open_c: 4, open_d: 5, open_e: 6, open_f: 7, open_g: 8,
  open_a: 9, drop_c_sharp: 10, drop_c_sharp_alt_1: 11,
  drop_c: 13, drop_b: 14, drop_a: 15, dadgad: 16,
  half_step_down: 17, bass_standard: 18, bass_drop_d: 19,
  bass_drop_c: 20, bass_bead: 32, bass_full_step_down: 33,
  bass_half_step_down: 34, ukulele_standard: 25, ukulele_low_g: 26,
  ukulele_traditional: 35, ukulele_english: 36, ukulele_canadian: 28,
  ukulele_baritone: 37, ukulele_slide: 38, ukulele_slack_key: 39,
};

// Heartbeat: while the tuner page is claimed, the amp periodically notifies
// feature 0x0002 (empty value); the app answers each one with this fixed
// command=4 frame carrying feature 0x0002 and no value, or the amp leaves
// the tuner page by itself after a few seconds. Per docs/protocol.md, this
// echo was implemented but NOT confirmed on real hardware -- best effort.
const HEARTBEAT_ECHO_FRAME = new Uint8Array([0x00, 0xdd, 0x04, 0x00, 0x01, 0x00, 0x04, 0x00, 0x02, 0x00, 0x00, 0x00]);

// Preset operations (feature 0x3446), ported from preset_controls.py's
// _operation(): duplicate/save_as create a new preset (device assigns the
// ID), rename/save_user_preset mutate the existing one in place.
// factory_reset/delete/discard are irreversible (no undo on the device) --
// see factoryResetPreset()/deletePreset()/discardEdits() below, which require
// an explicit confirmDestructive=true the same way controls.py's Controls
// class does, never settable except after the user's own confirm().
const PRESET_OPERATION_FEATURE = 0x3446;
const PRESET_OPERATIONS = {
  duplicate: 1, rename: 3, save_user_preset: 4, save_as: 9,
  factory_reset: 2, delete: 7, discard: 8,
};

// Onboard controls added by examining the independent, MIT-licensed
// bandbox-stagehand project's hardware captures of a Trio (see
// docs/protocol.md's "Additional controls from examining bandbox-stagehand");
// none of these have been exercised against our own hardware yet.
const DI_OUTPUT_LOCATIONS = { phone: 0, flash_drive: 1, computer: 2 };
const PICKUP_TYPES = { single_coil: 0, active: 1, passive_humbucker: 2 };
const ACTIVE_AUDIO_SOURCES = { 0: "none", 1: "bluetooth", 2: "aux", 3: "usb_drive", 7: "computer" };
const STEM_CHANNEL_TYPES = { off: 0, guitar: 1, vocals: 2, drums: 3 };

function buildGetFrame(featureId) {
  const frame = new Uint8Array(10);
  frame[0] = 0x00; frame[1] = 0xdd;
  frame[2] = 0x01; frame[3] = 0x00; // command = 1 (plain GET)
  frame[4] = 0x01; frame[5] = 0x00; // packet_count=1, packet_index=0
  frame[6] = 0x02; frame[7] = 0x00; // len = 2 (just the feature id)
  frame[8] = featureId & 0xff;
  frame[9] = (featureId >> 8) & 0xff;
  return frame;
}

function buildFrame(featureId, valueBytes) {
  // command=2 (write, or a parameterized read -- same wire shape either
  // way; see ControlRequest.swift, setting_write only gates validation).
  const payload = new Uint8Array(4 + valueBytes.length);
  payload[0] = featureId & 0xff;
  payload[1] = (featureId >> 8) & 0xff;
  payload[2] = valueBytes.length & 0xff;       // value length, LE
  payload[3] = (valueBytes.length >> 8) & 0xff;
  payload.set(valueBytes, 4);

  const frame = new Uint8Array(8 + payload.length);
  frame[0] = 0x00; frame[1] = 0xdd;          // identifier 0xDD00, LE
  frame[2] = 0x02; frame[3] = 0x00;          // command = 2
  frame[4] = 0x01;                           // packet_count = 1
  frame[5] = 0x00;                           // packet_index = 0
  frame[6] = payload.length & 0xff;          // len, LE
  frame[7] = (payload.length >> 8) & 0xff;
  frame.set(payload, 8);
  return frame;
}

// Shared by the single-packet path below and by the notify handler's
// multi-packet reassembly: <status:u16 LE> then repeated
// <feature_id:u16 LE><length:u16 LE><value bytes>.
function parseFeaturesFromStatusPayload(payload) {
  if (payload.length < 2) return null;
  const status = payload[0] | (payload[1] << 8);
  const features = [];
  let pos = 2;
  while (pos + 4 <= payload.length) {
    const featureId = payload[pos] | (payload[pos + 1] << 8);
    const length = payload[pos + 2] | (payload[pos + 3] << 8);
    pos += 4;
    if (pos + length > payload.length) break;
    features.push({ id: "0x" + featureId.toString(16).toUpperCase().padStart(4, "0"),
                     valueHex: toHex(payload.slice(pos, pos + length)) });
    pos += length;
  }
  return { status, features };
}

function decodeFrame(dataView) {
  const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset, dataView.byteLength);
  if (bytes.length < 8) return { error: "truncated header", hex: toHex(bytes) };
  const identifier = bytes[0] | (bytes[1] << 8);
  const command = bytes[2] | (bytes[3] << 8);
  const count = bytes[4];
  const index = bytes[5];
  const size = bytes[6] | (bytes[7] << 8);
  const result = {
    identifier, command, count, index, size,
    forwarded: identifier === 0xdd01,
    hex: toHex(bytes),
  };
  if (count !== 1 || index !== 0) {
    // One logical reply split across `count` notifications (index 0..count-1)
    // -- happens when the negotiated BLE MTU is too small for the whole
    // reply in one packet, e.g. the preset inventory (0x3440) with 27+ names.
    // The caller (the notify handler) buffers these by packet_index and
    // reassembles; this function only decodes a single packet's header.
    result.note = "fragment, buffered for reassembly";
    result.payload = bytes.slice(8);
    return result;
  }
  const parsed = parseFeaturesFromStatusPayload(bytes.slice(8));
  if (!parsed) { result.note = "missing status"; return result; }
  result.status = parsed.status;
  result.features = parsed.features;
  return result;
}

function toHex(bytes) {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

function readFloat32LE(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getFloat32(0, true);
}

function writeFloat32LE(value) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, value, true);
  return b;
}

// ---- feature-value decoders (mirror current_preset.py / onboard_controls.py) ----

function parseInventory(bytes) {
  const records = [];
  let pos = 0;
  while (pos < bytes.length) {
    const presetId = bytes[pos], genre = bytes[pos + 1], length = bytes[pos + 2];
    pos += 3;
    const name = new TextDecoder("utf-8").decode(bytes.slice(pos, pos + length));
    pos += length;
    records.push({ presetId, genre, name });
  }
  return records;
}

function parseSelection(bytes) {
  return { channel: bytes[0], presetId: bytes[1] };
}

function parsePresetInfo(bytes) {
  const presetId = bytes[0], genre = bytes[1], nameLength = bytes[2];
  let pos = 3 + nameLength;
  const name = new TextDecoder("utf-8").decode(bytes.slice(3, 3 + nameLength));
  const slotCount = bytes[pos]; pos += 1;
  const slots = [];
  for (let s = 0; s < slotCount; s++) {
    const slotId = bytes[pos], algorithmId = bytes[pos + 1], configId = bytes[pos + 2],
          bypassRaw = bytes[pos + 3], parameterCount = bytes[pos + 4];
    pos += 5;
    const parameters = [];
    for (let p = 0; p < parameterCount; p++) {
      const parameterId = bytes[pos];
      const value = readFloat32LE(bytes, pos + 1);
      parameters.push({ parameterId, value });
      pos += 5;
    }
    slots.push({ slotId, algorithmId, configId, bypassRaw, parameters });
  }
  return { presetId, genre, name, slots };
}

function parseChannelInput(bytes) {
  return { channel: bytes[0], plugged: bytes[1] !== 0, inputType: bytes[2] };
}

function parseVolume(bytes) {
  return { channel: bytes[0], inputType: bytes[1], volume: bytes[2] };
}

// 0x3106 unsolicited tuner measurement: f32 frequency (Hz) | u8 string mode |
// f32 result (amp's own -150..150 deviation scale, unit not independently
// verified) | u8 has_signal. Mirrors onboard_controls.py's decode_response.
function parseTunerMeasurement(bytes) {
  return {
    frequency: readFloat32LE(bytes, 0),
    mode: bytes[4],
    result: readFloat32LE(bytes, 5),
    hasSignal: bytes[9] !== 0,
  };
}

function parsePageInUse(bytes) {
  return { page: bytes[0], state: bytes[1] };
}

function encodePresetName(name) {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length > 255) throw new Error("preset name exceeds the one-byte UTF-8 length field");
  return bytes;
}

// Mirrors preset_controls.py's _operation(): channel, op code, source_id,
// 255 (destination is device-assigned, never sent), genre (255 if omitted),
// name length, name bytes.
function buildOperationValue(action, channel, sourceId, name, genre) {
  const encoded = name == null ? new Uint8Array(0) : encodePresetName(name);
  const value = new Uint8Array(6 + encoded.length);
  value.set([channel, PRESET_OPERATIONS[action], sourceId, 255,
             genre == null ? 255 : genre, encoded.length], 0);
  value.set(encoded, 6);
  return value;
}

// Mirrors preset_controls.py's _fields(): same layout, 255 = omitted.
function parseOperationFields(bytes) {
  const nameLength = bytes[5];
  if (bytes.length !== 6 + nameLength) throw new Error("operation response length does not match its name field");
  return {
    channel: bytes[0], operation: bytes[1],
    sourceId: bytes[2] === 255 ? null : bytes[2],
    newPresetId: bytes[3] === 255 ? null : bytes[3],
    genre: bytes[4] === 255 ? null : bytes[4],
    name: new TextDecoder("utf-8").decode(bytes.slice(6, 6 + nameLength)),
  };
}

class EffectCatalog {
  constructor(data) {
    this.data = data;
    this.byModelId = new Map(data.models.map(m => [m.model_id, m]));
  }

  static async load(url = "effect_catalog.json") {
    const data = await (await fetch(url)).json();
    return new EffectCatalog(data);
  }

  modelsForSlot(slotId) {
    return this.data.models.filter(m => m.slot_id === slotId);
  }

  findModel(algorithmId, configId) {
    return this.data.models.find(m => m.algorithm_id === algorithmId && m.config_id === configId);
  }

  model(modelId) {
    const m = this.byModelId.get(modelId);
    if (!m) throw new Error(`unknown model_id: ${modelId}`);
    return m;
  }
}

class BandBoxBLE {
  constructor(onLog) {
    this.onLog = onLog || (() => {});
    this.device = null;
    this.writeChar = null;
    this.pending = []; // FIFO of {resolve, reject} for in-flight request()s
    this._fragmentBuffer = null; // multi-packet reassembly state; see decodeFrame
    this.onTunerMeasurement = null; // set by caller: (measurement) => {...}
    this.onLooperUpdate = null; // set by startLooperMonitor(): (partialState) => {...}
    this._looperMonitorActive = false;
  }

  get deviceName() {
    return this.device ? this.device.name : null;
  }

  // showAll bypasses the name/service filters and lists every nearby BLE
  // device instead. Needed because the Solo sometimes advertises with no
  // name and without the control service UUID in its advertisement data
  // (only exposed later via GATT), so neither filter below ever matches it
  // -- unlike BandBoxProbe.swift's CoreBluetooth path, Web Bluetooth's
  // requestDevice() chooser has no RSSI or other way to tell candidates
  // apart, so in a crowded area (neighbors' BLE devices too) this alone
  // isn't enough; see scanByRssi() below for a way to actually rank them.
  async connect(showAll = false) {
    if (!navigator.bluetooth) {
      throw new Error("Web Bluetooth not available in this browser (needs Chrome/Edge/Opera, https or localhost)");
    }
    const device = await navigator.bluetooth.requestDevice(
      showAll
        ? { acceptAllDevices: true, optionalServices: [SERVICE_UUID] }
        : {
            filters: [{ namePrefix: "JBL BandBox" }, { services: [SERVICE_UUID] }],
            optionalServices: [SERVICE_UUID],
          }
    );
    await this._connectToDevice(device);
  }

  // Scans with navigator.bluetooth.requestLEScan(), an experimental API
  // (enable chrome://flags/#enable-experimental-web-platform-features,
  // restart Chrome) that reports each advertisement's RSSI directly to the
  // page -- unlike requestDevice()'s blind native chooser. onUpdate is
  // called repeatedly with the candidate list sorted strongest-first, so
  // power-cycling the Solo and watching which entry jumps to the top (near
  // -40..-60 dBm when close) identifies it even among many neighbors'
  // devices. Returns a stop() function; call it to end the scan.
  scanByRssi(onUpdate) {
    if (!navigator.bluetooth || !navigator.bluetooth.requestLEScan) {
      throw new Error(
        "requestLEScan not supported -- enable chrome://flags/#enable-experimental-web-platform-features and restart Chrome"
      );
    }
    const seen = new Map(); // device.id -> {device, rssi, name}
    const emit = () => {
      const list = Array.from(seen.values()).sort((a, b) => b.rssi - a.rssi);
      onUpdate(list);
    };
    const onAdvertisement = (event) => {
      seen.set(event.device.id, { device: event.device, rssi: event.rssi, name: event.device.name || null });
      emit();
    };
    navigator.bluetooth.addEventListener("advertisementreceived", onAdvertisement);

    let scan = null;
    const scanning = navigator.bluetooth
      .requestLEScan({ acceptAllAdvertisements: true, keepRepeatedDevices: true })
      .then((s) => {
        scan = s;
      });

    return async () => {
      await scanning;
      if (scan) scan.stop();
      navigator.bluetooth.removeEventListener("advertisementreceived", onAdvertisement);
    };
  }

  // Connects to a BluetoothDevice obtained from scanByRssi()'s candidate list.
  async connectScanned(device) {
    await this._connectToDevice(device);
  }

  async _connectToDevice(device) {
    this.device = device;
    this.onLog(`picked device: ${this.device.name || "(unnamed)"}`);
    this.device.addEventListener("gattserverdisconnected", () => {
      this.stopLooperMonitor();
      this.onLog("disconnected");
    });

    const server = await this.device.gatt.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);
    this.writeChar = await service.getCharacteristic(WRITE_CHAR_UUID);
    const notifyChar = await service.getCharacteristic(NOTIFY_CHAR_UUID);

    await notifyChar.startNotifications();
    notifyChar.addEventListener("characteristicvaluechanged", (ev) => {
      let decoded = decodeFrame(ev.target.value);

      if (decoded.count > 1) {
        // Multi-packet reply: buffer by packet_index until every fragment
        // 0..count-1 has arrived, then reassemble and parse exactly like a
        // single-packet reply. A new index 0 (or a different count) resets
        // the buffer -- this transport only has one request in flight at a
        // time, so a stale partial buffer should never block a fresh reply.
        if (decoded.index === 0 || !this._fragmentBuffer || this._fragmentBuffer.count !== decoded.count) {
          this._fragmentBuffer = { count: decoded.count, chunks: new Array(decoded.count).fill(null) };
        }
        this._fragmentBuffer.chunks[decoded.index] = decoded.payload;
        this.onLog(`<- notify fragment ${decoded.index + 1}/${decoded.count}`);
        if (this._fragmentBuffer.chunks.some(c => c === null)) return; // still waiting on more fragments

        const total = this._fragmentBuffer.chunks.reduce((n, c) => n + c.length, 0);
        const combined = new Uint8Array(total);
        let offset = 0;
        for (const chunk of this._fragmentBuffer.chunks) { combined.set(chunk, offset); offset += chunk.length; }
        this._fragmentBuffer = null;

        const parsed = parseFeaturesFromStatusPayload(combined);
        if (!parsed) { this.onLog("reassembled frame missing status"); return; }
        decoded = { identifier: decoded.identifier, command: decoded.command, count: 1, index: 0,
                    forwarded: decoded.forwarded, status: parsed.status, features: parsed.features };
      }

      this.onLog(`<- notify: ${JSON.stringify(decoded)}`);
      // Streamed tuner measurements and the tuner-page heartbeat are always
      // unsolicited pushes (like looper position ticks), never a reply to a
      // pending request() -- handle them regardless of the pending queue.
      for (const feature of decoded.features || []) {
        if (feature.id === "0x3106" && this.onTunerMeasurement) {
          this.onTunerMeasurement(parseTunerMeasurement(hexToBytes(feature.valueHex)));
        } else if (feature.id === "0x0002") {
          this._echoHeartbeat();
        } else if (feature.id === "0x3143" && this.onLooperUpdate) {
          // Pushed spontaneously while recording/playing (re/PROTOCOL.md).
          const b = hexToBytes(feature.valueHex);
          this.onLooperUpdate({ length: b[0] | (b[1] << 8) });
        } else if (feature.id === "0x3146" && this.onLooperUpdate) {
          // Pushed spontaneously, including a reliable `0` at every loop wrap.
          const b = hexToBytes(feature.valueHex);
          this.onLooperUpdate({ position: b[0] | (b[1] << 8) });
        } else if (feature.id === "0x3145" && this.onLooperUpdate) {
          // Play/pause echo back as an unsolicited c3 on top of their c2 ack.
          this.onLooperUpdate({ playbackState: hexToBytes(feature.valueHex)[0] });
        }
      }
      // Match against the OLDEST pending waiter whose expectedFeatureHex is
      // present in this notification, not just pending[0] -- two different
      // reads can be genuinely concurrent (e.g. the looper monitor's
      // background poll overlapping a button-triggered read), and matching
      // only the head would let an unrelated reply permanently block every
      // other pending waiter behind it.
      const idx = this.pending.findIndex((w) =>
        !w.expectedFeatureHex || (decoded.features || []).some((f) => f.id === w.expectedFeatureHex));
      if (idx === -1) return; // no pending waiter wants this; unsolicited push
      const [waiter] = this.pending.splice(idx, 1);
      waiter.resolve(decoded);
    });

    this.onLog("connected, notifications enabled");
  }

  async _send(frame) {
    if (!this.writeChar) throw new Error("not connected");
    this.onLog(`-> write: ${toHex(frame)}`);
    if (this.writeChar.properties.writeWithoutResponse) {
      await this.writeChar.writeValueWithoutResponse(frame);
    } else {
      await this.writeChar.writeValueWithResponse(frame);
    }
  }

  /** Send a frame and resolve with the next notification that carries
   * expectedFeatureHex (e.g. "0x3442"), ignoring any unsolicited
   * notifications in between -- the looper pushes unprompted position/state
   * ticks (~1/s while active) that would otherwise be mistaken for the
   * reply to an unrelated request. Pass no expectedFeatureHex to accept
   * the very next notification regardless of content (legacy behavior). */
  async request(frame, expectedFeatureHex, timeoutMs = 4000) {
    const promise = new Promise((resolve, reject) => {
      const waiter = {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject,
        expectedFeatureHex,
      };
      const timer = setTimeout(() => {
        const idx = this.pending.indexOf(waiter);
        if (idx !== -1) this.pending.splice(idx, 1);
        reject(new Error("timed out waiting for a response"));
      }, timeoutMs);
      this.pending.push(waiter);
    });
    await this._send(frame);
    return promise;
  }

  async _echoHeartbeat() {
    try {
      await this._send(HEARTBEAT_ECHO_FRAME);
    } catch (e) {
      this.onLog(`heartbeat echo failed: ${e.message || e}`);
    }
  }

  async writeFeature(featureId, valueBytes) {
    return this._send(buildFrame(featureId, valueBytes));
  }

  // ---- preset select / looper (verified on hardware) ----

  async selectPreset(channel, presetId) {
    return this.writeFeature(0x3442, [channel & 0xff, presetId & 0xff]);
  }

  // 0x3140 is both the looper transport write and the GET for
  // looper_recording_state (0=stop/empty, 1-3=recording, 4=undo, 5=discard,
  // 6=cancel -- see onboard_controls.py's LOOPER_RECORDING).
  async looperRecordingState() {
    const resp = await this.request(buildGetFrame(0x3140), "0x3140");
    const feature = (resp.features || []).find(f => f.id === "0x3140");
    if (!feature) throw new Error("no looper_recording_state in response");
    return hexToBytes(feature.valueHex)[0];
  }

  async looper(action) {
    const cmd = LOOPER_COMMANDS[action];
    if (!cmd) throw new Error(`unknown looper action: ${action}`);
    const [featureId, value] = cmd;
    if (action === "start") {
      // "start" only begins a fresh recording when the device is actually
      // settled back to recording_state=0 -- sent too soon after delete/stop
      // (still mid-transition), the device reads it as an overdub instead
      // and nothing visibly happens. Poll briefly for the confirmed-empty
      // state first, mirroring the guard looper_controls.py applies on the
      // officially exposed path, instead of racing a bare write.
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline) {
        if ((await this.looperRecordingState()) === 0) break;
        await new Promise((r) => setTimeout(r, 150));
      }
    }
    return this.writeFeature(featureId, value);
  }

  // 0x3145 is both the playback transport write and the GET for
  // looper_playback_state (0=stop, 1=play, 2=pause, 3=resume).
  async getLooperPlaybackState() {
    return this._getByte(LOOPER_PLAYBACK_ID, "0x3145");
  }

  async getLooperLength() {
    return this._getU16(LOOPER_LENGTH_ID, "0x3143");
  }

  async getLooperPosition() {
    return this._getU16(LOOPER_POSITION_ID, "0x3146");
  }

  async getLooperLayers() {
    return this._getByte(LOOPER_LAYERS_ID, "0x3148");
  }

  async getLooperBars() {
    return this._getByte(LOOPER_BARS_ID, "0x3147");
  }

  async getLooperDuration() {
    const resp = await this.request(buildGetFrame(LOOPER_DURATION_ID), "0x314A");
    const feature = (resp.features || []).find(f => f.id === "0x314A");
    if (!feature) throw new Error("no 0x314A feature in response");
    const b = hexToBytes(feature.valueHex);
    return (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
  }

  /** Start live-tracking the looper's state machine. onUpdate is called with
   * partial state ({recordingState, playbackState, length, position, layers})
   * -- merge it into whatever you already have, don't replace. recordingState
   * is NOT pushed spontaneously (re/PROTOCOL.md), so it's polled every tick.
   * playbackState IS pushed on an app-initiated play/pause write, but NOT
   * confirmed for the amp's own implicit stop-then-autoplay transition --
   * so it's polled every tick too, rather than trusting push alone to catch
   * that case. length/position arrive as push notifications once primed. */
  startLooperMonitor(onUpdate, intervalMs = 300) {
    this.onLooperUpdate = onUpdate;
    this._looperMonitorActive = true;
    (async () => {
      try {
        const recordingState = await this.looperRecordingState();
        const playbackState = await this.getLooperPlaybackState();
        const length = await this.getLooperLength();
        const position = await this.getLooperPosition();
        const layers = await this.getLooperLayers();
        if (this.onLooperUpdate) this.onLooperUpdate({ recordingState, playbackState, length, position, layers });
      } catch (e) {
        this.onLog(`looper initial read failed: ${e.message || e}`);
      }
      while (this._looperMonitorActive) {
        await new Promise((r) => setTimeout(r, intervalMs));
        if (!this._looperMonitorActive) break;
        try {
          const recordingState = await this.looperRecordingState();
          if (!this._looperMonitorActive) break;
          const playbackState = await this.getLooperPlaybackState();
          if (this.onLooperUpdate) this.onLooperUpdate({ recordingState, playbackState });
        } catch (e) {
          this.onLog(`looper poll failed: ${e.message || e}`);
        }
      }
    })();
  }

  stopLooperMonitor() {
    this._looperMonitorActive = false;
    this.onLooperUpdate = null;
  }

  // ---- reads (not yet exercised on hardware) ----

  async getInventory() {
    const resp = await this.request(buildGetFrame(0x3440), "0x3440");
    const feature = (resp.features || []).find(f => f.id === "0x3440");
    if (!feature) throw new Error("no 0x3440 feature in response");
    return parseInventory(hexToBytes(feature.valueHex));
  }

  async getSelection(channel) {
    const resp = await this.request(buildFrame(0x3441, [channel]), "0x3442");
    const feature = (resp.features || []).find(f => f.id === "0x3442");
    if (!feature) throw new Error("no 0x3442 feature in response");
    return parseSelection(hexToBytes(feature.valueHex));
  }

  /** Confirmed on hardware (via the native Swift client, not webble itself)
   * to always serve the preset's SAVED content, never live/preview state --
   * even called right after the device echoed accepting a live edit, this
   * still returned the old, unchanged value. Don't use it to check whether
   * a live edit or a discardEdits() actually took effect. */
  async getPresetDetail(presetId) {
    const resp = await this.request(buildFrame(0x3443, [presetId]), "0x3444");
    const feature = (resp.features || []).find(f => f.id === "0x3444");
    if (!feature) throw new Error("no 0x3444 feature in response");
    return parsePresetInfo(hexToBytes(feature.valueHex));
  }

  async getChannelInput(channel) {
    const resp = await this.request(buildFrame(0x3400, [channel]), "0x3401");
    const feature = (resp.features || []).find(f => f.id === "0x3401");
    if (!feature) throw new Error("no 0x3401 feature in response");
    return parseChannelInput(hexToBytes(feature.valueHex));
  }

  async getVolume(channel, inputType) {
    const resp = await this.request(buildFrame(0x3405, [channel, inputType]), "0x3406");
    const feature = (resp.features || []).find(f => f.id === "0x3406");
    if (!feature) throw new Error("no 0x3406 feature in response");
    return parseVolume(hexToBytes(feature.valueHex));
  }

  async getMasterVolume() {
    return this.getVolume(0, 0);
  }

  // ---- effect writes (need a slot read first -- see class docstring) ----

  /** slotSnapshot: one entry from getPresetDetail(presetId).slots. */
  async setEffectModel(catalog, channel, presetId, slotId, currentModelId, targetModelId) {
    const current = catalog.model(currentModelId);
    const target = catalog.model(targetModelId);
    if (target.slot_id !== slotId) throw new Error("model is not allowed in this slot");
    if (currentModelId === targetModelId) throw new Error("that model is already selected");
    const value = new Uint8Array([
      channel, presetId, current.model_change_code, slotId,
      target.algorithm_id, target.config_id, BYPASS_ENCODING.omitted, 0,
    ]);
    return this.writeFeature(EFFECT_FEATURE, value);
  }

  async setEffectBypass(channel, presetId, slotSnapshot, active) {
    const bypassRaw = active ? BYPASS_ENCODING.active : BYPASS_ENCODING.bypassed;
    if (slotSnapshot.bypassRaw === bypassRaw) throw new Error("already in that bypass state");
    const params = slotSnapshot.parameters;
    const value = new Uint8Array(8 + params.length * 5);
    value.set([channel, presetId, EFFECT_CHANGE.bypass, slotSnapshot.slotId,
                slotSnapshot.algorithmId, slotSnapshot.configId, bypassRaw, params.length], 0);
    let pos = 8;
    for (const p of params) {
      value[pos] = p.parameterId;
      value.set(writeFloat32LE(p.value), pos + 1);
      pos += 5;
    }
    return this.writeFeature(EFFECT_FEATURE, value);
  }

  /** uiValue is the UI-scale integer; wireMultiplier comes from the catalog
   * parameter definition (1.0 for almost everything, 0.1 for Compressor Ratio). */
  async setEffectParameter(channel, presetId, slotSnapshot, parameterId, uiValue, wireMultiplier) {
    const value = new Uint8Array(13);
    value.set([channel, presetId, EFFECT_CHANGE.parameter, slotSnapshot.slotId,
                slotSnapshot.algorithmId, slotSnapshot.configId, slotSnapshot.bypassRaw, 1], 0);
    value[8] = parameterId;
    value.set(writeFloat32LE(uiValue * wireMultiplier), 9);
    return this.writeFeature(EFFECT_FEATURE, value);
  }

  // ---- preset save/duplicate/rename (need current selection to match
  // sourceId -- same precondition as the Python controller) ----

  async presetOperation(action, channel, sourceId, name, genre) {
    const value = buildOperationValue(action, channel, sourceId, name, genre);
    const resp = await this.request(buildFrame(PRESET_OPERATION_FEATURE, value), "0x3446");
    const feature = (resp.features || []).find(f => f.id === "0x3446");
    if (!feature) throw new Error("no 0x3446 feature in response");
    return parseOperationFields(hexToBytes(feature.valueHex));
  }

  /** Duplicate the selected sourceId into a new preset; device assigns newPresetId. */
  async duplicatePreset(channel, sourceId, name, genre) {
    return this.presetOperation("duplicate", channel, sourceId, name, genre);
  }

  /** Save the current preview as a new preset, preserving sourceId. */
  async saveAsPreset(channel, sourceId, name, genre) {
    return this.presetOperation("save_as", channel, sourceId, name, genre);
  }

  /** Overwrite a USER preset (ID 51+) with the current preview. */
  async saveUserPreset(channel, presetId) {
    if (presetId < 51) throw new Error("only user presets (ID 51+) can be saved this way");
    return this.presetOperation("save_user_preset", channel, presetId, null, null);
  }

  /** Rename a USER preset (ID 51+) without changing its sound. */
  async renamePreset(channel, presetId, name) {
    if (presetId < 51) throw new Error("only user presets (ID 51+) can be renamed");
    return this.presetOperation("rename", channel, presetId, name, null);
  }

  // ---- destructive preset operations (irreversible, no undo on the device --
  // from examining bandbox-stagehand). Exercised via this project's native
  // Swift client on a real Trio in Dec 2026 (see docs/protocol.md), not via
  // webble itself yet -- see each method's own note for exactly what that
  // confirmed. confirmDestructive must be the literal boolean true: the
  // caller (UI code) must have already gotten the user's explicit, specific
  // confirmation (e.g. window.confirm()) for this exact action before
  // passing it -- never set it automatically, and never from a cached or
  // earlier confirmation. ----

  /** Irreversibly restore a factory preset (ID<51) to its factory defaults,
   * discarding any saved edits. Only factory presets have one. Hardware
   * (native client): acknowledged with the right source ID, but not
   * meaningfully testable -- nothing to revert on an unmodified factory
   * preset, and the protocol itself blocks saving over one to modify it first. */
  async factoryResetPreset(channel, presetId, confirmDestructive = false) {
    if (presetId >= 51) throw new Error("factory_reset only applies to factory presets (ID < 51)");
    if (confirmDestructive !== true) throw new Error("confirmDestructive must be explicitly true; this cannot be undone");
    return this.presetOperation("factory_reset", channel, presetId, null, null);
  }

  /** Irreversibly delete a USER preset (ID 51+). Factory presets are
   * protected. Hardware (native client): confirmed -- duplicated a preset to
   * get a real user ID, deleted it, and a fresh inventory read afterward
   * showed it gone. */
  async deletePreset(channel, presetId, confirmDestructive = false) {
    if (presetId < 51) throw new Error("factory presets cannot be deleted; only user presets (ID 51+)");
    if (confirmDestructive !== true) throw new Error("confirmDestructive must be explicitly true; this cannot be undone");
    return this.presetOperation("delete", channel, presetId, null, null);
  }

  /** Irreversibly discard presetId's live unsaved edits, reverting to its
   * last saved state. Hardware (native client): the device accepted and
   * acknowledged it (correct source ID on the 0x3446 reply) after two
   * different live edits, but its *effect* on content could not be verified
   * -- getPresetDetail()/0x3444 only ever reads the SAVED preset, never
   * live/preview state, so there is no implemented read to check against. */
  async discardEdits(channel, presetId, confirmDestructive = false) {
    if (confirmDestructive !== true) throw new Error("confirmDestructive must be explicitly true; this cannot be undone");
    return this.presetOperation("discard", channel, presetId, null, null);
  }

  // ---- tuner (see docs/protocol.md's "Tuner session"; confirmed on hardware
  // from here, still not exercised by this project's own Swift/Python code) ----

  async _getByte(featureId, expectedHex) {
    const resp = await this.request(buildGetFrame(featureId), expectedHex);
    const feature = (resp.features || []).find(f => f.id === expectedHex);
    if (!feature) throw new Error(`no ${expectedHex} feature in response`);
    return hexToBytes(feature.valueHex)[0];
  }

  async _getU16(featureId, expectedHex) {
    const resp = await this.request(buildGetFrame(featureId), expectedHex);
    const feature = (resp.features || []).find(f => f.id === expectedHex);
    if (!feature) throw new Error(`no ${expectedHex} feature in response`);
    const b = hexToBytes(feature.valueHex);
    return b[0] | (b[1] << 8);
  }

  async getTunerEnabled() {
    return (await this._getByte(0x3100, "0x3100")) !== 0;
  }

  async setTunerEnabled(enabled) {
    return this.writeFeature(0x3100, [enabled ? 1 : 0]);
  }

  async getTunerMode() {
    return this._getByte(0x3101, "0x3101");
  }

  async setTunerMode(mode) {
    if (!(mode in TUNER_MODES)) throw new Error(`tuner mode must be one of: ${Object.keys(TUNER_MODES)}`);
    return this.writeFeature(0x3101, [TUNER_MODES[mode]]);
  }

  async getTunerInstrument() {
    return this._getByte(0x3102, "0x3102");
  }

  async setTunerInstrument(instrument) {
    if (!(instrument in TUNER_INSTRUMENTS)) throw new Error(`tuner instrument must be one of: ${Object.keys(TUNER_INSTRUMENTS)}`);
    return this.writeFeature(0x3102, [TUNER_INSTRUMENTS[instrument]]);
  }

  async getTunerTuning() {
    return this._getByte(0x3104, "0x3104");
  }

  async setTunerTuning(tuning) {
    if (!(tuning in TUNER_TUNINGS)) throw new Error(`tuner tuning must be one of: ${Object.keys(TUNER_TUNINGS)}`);
    return this.writeFeature(0x3104, [TUNER_TUNINGS[tuning]]);
  }

  async getTunerReferenceHz() {
    const resp = await this.request(buildGetFrame(0x3103), "0x3103");
    const feature = (resp.features || []).find(f => f.id === "0x3103");
    if (!feature) throw new Error("no 0x3103 feature in response");
    const bytes = hexToBytes(feature.valueHex);
    return (bytes[0] | (bytes[1] << 8)) / 10;
  }

  async setTunerReferenceHz(hz) {
    const raw = Math.round(hz * 10);
    if (!Number.isFinite(hz) || raw < 4200 || raw > 4600) {
      throw new Error("tuner reference must be 420.0..460.0 Hz in 0.1 Hz steps");
    }
    return this.writeFeature(0x3103, [raw & 0xff, (raw >> 8) & 0xff]);
  }

  /** Read the current instrument/mode/tuning/reference in one call, as the
   * app does before enabling the tuner (see docs/protocol.md). */
  async getTunerSettings() {
    return {
      instrument: await this.getTunerInstrument(),
      mode: await this.getTunerMode(),
      tuning: await this.getTunerTuning(),
      referenceHz: await this.getTunerReferenceHz(),
    };
  }

  async claimTunerPage() {
    return this.writeFeature(0x3804, [TUNER_PAGE, PAGE_STATES.app_in_use]);
  }

  async releaseTunerPage() {
    return this.writeFeature(0x3804, [TUNER_PAGE, PAGE_STATES.not_in_use]);
  }

  async getTunerPageInUse() {
    const resp = await this.request(buildFrame(0x3803, [TUNER_PAGE]), "0x3804");
    const feature = (resp.features || []).find(f => f.id === "0x3804");
    if (!feature) throw new Error("no 0x3804 feature in response");
    return parsePageInUse(hexToBytes(feature.valueHex));
  }

  /** Claim the tuner page and enable the tuner. Measurements then stream as
   * 0x3106 notifications to onTunerMeasurement -- set that before calling.
   * Settings default to whatever the amp already has (pass to override). */
  async startTuner({ instrument, mode, tuning, referenceHz } = {}) {
    await this.claimTunerPage();
    if (instrument != null) await this.setTunerInstrument(instrument);
    if (mode != null) await this.setTunerMode(mode);
    if (tuning != null) await this.setTunerTuning(tuning);
    if (referenceHz != null) await this.setTunerReferenceHz(referenceHz);
    await this.setTunerEnabled(true);
  }

  /** Disable the tuner and release the page. Per docs/protocol.md, skipping
   * this (or an unanswered heartbeat) makes the amp leave the page itself
   * after a few seconds anyway, but this is the clean, documented way. */
  async stopTuner() {
    await this.setTunerEnabled(false);
    await this.releaseTunerPage();
  }

  // ---- mixer writes ----

  async setMasterVolume(value) {
    return this.writeFeature(0x3406, [0, 0, value]);
  }

  async setChannelVolume(channel, inputType, value) {
    return this.writeFeature(0x3406, [channel, inputType, value]);
  }

  // ---- onboard controls from examining bandbox-stagehand (see
  // docs/protocol.md's "Additional controls from examining bandbox-stagehand");
  // not yet exercised on our own hardware. Mic/line EQ (0x31C3) is omitted:
  // that project found no working GET for it, only a self-arriving EVENT, so
  // there's no guarded request/response round trip to build a method on --
  // it still shows up as raw hex in the log via decodeFrame() like any other
  // unmatched notification. ----

  _setRangeByte(featureId, value, low, high, label) {
    if (!Number.isInteger(value) || value < low || value > high) {
      throw new Error(`${label} must be an integer ${low}..${high}`);
    }
    return this.writeFeature(featureId, [value]);
  }

  /** Confirmed read+write on hardware (native client, not webble itself). */
  async getMusicSourceVolume() {
    return this._getByte(0x2D42, "0x2D42");
  }

  async setMusicSourceVolume(value) {
    return this._setRangeByte(0x2D42, value, 0, 32, "music source volume");
  }

  /** NOT confirmed: the native client's Trio acked this GET with no reply at
   * all (empty ack, likely the same capability gap as pickup_type, the STEM
   * channel reads, and favorite_presets below) -- expect request() to time
   * out, not fail some other way. Read-only regardless: the official app is
   * reported to never write this either. */
  async getMusicSourceMuted() {
    return (await this._getByte(0x2D41, "0x2D41")) !== 0;
  }

  /** Confirmed read+write on hardware (native client, not webble itself).
   * Signed semitones. Only -3..+3 was exercised in bandbox-stagehand's
   * capture, which noted the app's picker may allow more -- unconfirmed, so
   * only the confirmed range is accepted here. */
  async getPitchShift() {
    const resp = await this.request(buildGetFrame(0x30C1), "0x30C1");
    const feature = (resp.features || []).find(f => f.id === "0x30C1");
    if (!feature) throw new Error("no 0x30C1 feature in response");
    return new Int8Array(hexToBytes(feature.valueHex).buffer)[0];
  }

  async setPitchShift(semitones) {
    if (!Number.isInteger(semitones) || semitones < -3 || semitones > 3) {
      throw new Error("pitch shift must be an integer -3..+3 (confirmed range only)");
    }
    return this.writeFeature(0x30C1, [semitones & 0xff]);
  }

  /** Confirmed read+write on hardware (native client, not webble itself). */
  async getDiOutputLocation() {
    return this._getByte(0x3180, "0x3180");
  }

  async setDiOutputLocation(location) {
    if (!(location in DI_OUTPUT_LOCATIONS)) {
      throw new Error(`di_output_location must be one of: ${Object.keys(DI_OUTPUT_LOCATIONS)}`);
    }
    return this.writeFeature(0x3180, [DI_OUTPUT_LOCATIONS[location]]);
  }

  async getDiDirectMonitor() {
    return (await this._getByte(0x3187, "0x3187")) !== 0;
  }

  async setDiDirectMonitor(enabled) {
    return this.writeFeature(0x3187, [enabled ? 1 : 0]);
  }

  /** Confirmed read-only on hardware (native client, not webble itself).
   * Unknown bits/values stay visible rather than being guessed at. */
  async getUsbStatus() {
    const raw = await this._getByte(0x200A, "0x200A");
    return { inserted: (raw & 0x80) !== 0, sourceRaw: raw & 0x7f };
  }

  /** Confirmed read-only on hardware (native client, not webble itself). */
  async getActiveAudioSource() {
    const raw = await this._getByte(0x0BA1, "0x0BA1");
    return { value: raw, name: ACTIVE_AUDIO_SOURCES[raw] };
  }

  // Confirmed read+write on hardware (native client, not webble itself), all four.
  async getMic1Delay() { return this._getByte(0x0C09, "0x0C09"); }
  async setMic1Delay(value) { return this._setRangeByte(0x0C09, value, 0, 12, "mic1 delay"); }
  async getMic1Reverb() { return this._getByte(0x0C0A, "0x0C0A"); }
  async setMic1Reverb(value) { return this._setRangeByte(0x0C0A, value, 0, 12, "mic1 reverb"); }

  async getMic2Delay() { return this._getByte(0x0C0D, "0x0C0D"); }
  async setMic2Delay(value) { return this._setRangeByte(0x0C0D, value, 0, 12, "mic2 delay"); }
  async getMic2Reverb() { return this._getByte(0x0C0E, "0x0C0E"); }
  async setMic2Reverb(value) { return this._setRangeByte(0x0C0E, value, 0, 12, "mic2 reverb"); }

  /** Confirmed read-only on hardware (native client, not webble itself);
   * calibrated unit still unverified (reads 0.0 on an unmodified channel). */
  async _getMicSensitivity(featureId, expectedHex) {
    const resp = await this.request(buildGetFrame(featureId), expectedHex);
    const feature = (resp.features || []).find(f => f.id === expectedHex);
    if (!feature) throw new Error(`no ${expectedHex} feature in response`);
    return readFloat32LE(hexToBytes(feature.valueHex), 0);
  }

  async getMic1Sensitivity() { return this._getMicSensitivity(0x0C0C, "0x0C0C"); }
  async getMic2Sensitivity() { return this._getMicSensitivity(0x0C10, "0x0C10"); }

  /** NOT confirmed: the native client's Trio acked this GET with no reply at
   * all (empty ack), even waiting 6s for an EVENT-style reply -- same
   * capability gap as stem_channel_type/volume and favorite_presets below.
   * Expect request() to time out, not fail some other way. Guitar channels
   * only (1 or 3); channel 2 has no guitar input. */
  async getPickupType(channel) {
    if (channel !== 1 && channel !== 3) throw new Error("pickup_type channel must be 1 or 3 (guitar channels)");
    const resp = await this.request(buildFrame(0x3402, [channel]), "0x3403");
    const feature = (resp.features || []).find(f => f.id === "0x3403");
    if (!feature) throw new Error("no 0x3403 feature in response");
    const b = hexToBytes(feature.valueHex);
    return { channel: b[0], value: b[1], name: Object.keys(PICKUP_TYPES).find(k => PICKUP_TYPES[k] === b[1]) };
  }

  /** NOT exercised on hardware: with the GET above returning no reply at
   * all, there's no readback to verify a SET against, so this was not
   * tested blind. */
  async setPickupType(channel, pickupType) {
    if (channel !== 1 && channel !== 3) throw new Error("pickup_type channel must be 1 or 3 (guitar channels)");
    if (!(pickupType in PICKUP_TYPES)) throw new Error(`pickup_type must be one of: ${Object.keys(PICKUP_TYPES)}`);
    return this.writeFeature(0x3403, [channel, PICKUP_TYPES[pickupType]]);
  }

  /** NOT confirmed as a query/response pair: the native client's Trio acked
   * this dedicated 0x3083 GET with no reply at all, same empty-ack behavior
   * as pickup_type/favorite_presets -- expect request() to time out. BUT
   * 0x3081 (this same response feature) demonstrably carries live data on
   * that unit: toggling stem_ai_enabled/stem_karaoke_enabled pushes an
   * unsolicited EVENT for it, so the response side works via push even
   * though the query side doesn't answer. This file's notify handler has no
   * dispatch case for that cascade (see the top-of-file note), so it's only
   * visible in the raw log unless a caller adds one. STEM AI channel
   * source: scoped to channels 1-2 only. */
  async getStemChannelType(channel) {
    if (channel !== 1 && channel !== 2) throw new Error("stem_channel_type channel must be 1 or 2");
    const resp = await this.request(buildFrame(0x3083, [channel]), "0x3081");
    const feature = (resp.features || []).find(f => f.id === "0x3081");
    if (!feature) throw new Error("no 0x3081 feature in response");
    const b = hexToBytes(feature.valueHex);
    return { channel: b[0], value: b[1] };
  }

  /** NOT exercised on hardware: with the dedicated GET above returning no
   * reply, there's no direct readback to verify this SET against (the
   * EVENT cascade from toggling stem_ai_enabled is a side effect, not a
   * readback of a value this SET chose). */
  async setStemChannelType(channel, stemType) {
    if (channel !== 1 && channel !== 2) throw new Error("stem_channel_type channel must be 1 or 2");
    if (!(stemType in STEM_CHANNEL_TYPES)) throw new Error(`stem_type must be one of: ${Object.keys(STEM_CHANNEL_TYPES)}`);
    return this.writeFeature(0x3081, [channel, STEM_CHANNEL_TYPES[stemType]]);
  }

  /** NOT confirmed as a query/response pair -- same empty-ack behavior on
   * the dedicated 0x3084 GET as getStemChannelType() above; 0x3082 (this
   * response feature) gets the same live EVENT cascade. STEM AI channel
   * volume, raw steps 0..32 (channel 3 = "Others"). */
  async getStemChannelVolume(channel) {
    if (![1, 2, 3].includes(channel)) throw new Error("stem_channel_volume channel must be 1, 2, or 3 (3 = Others)");
    const resp = await this.request(buildFrame(0x3084, [channel]), "0x3082");
    const feature = (resp.features || []).find(f => f.id === "0x3082");
    if (!feature) throw new Error("no 0x3082 feature in response");
    const b = hexToBytes(feature.valueHex);
    return { channel: b[0], value: b[1] };
  }

  /** NOT exercised on hardware, same reasoning as setStemChannelType() above. */
  async setStemChannelVolume(channel, level) {
    if (![1, 2, 3].includes(channel)) throw new Error("stem_channel_volume channel must be 1, 2, or 3 (3 = Others)");
    if (!Number.isInteger(level) || level < 0 || level > 32) throw new Error("stem channel volume must be 0..32");
    return this.writeFeature(0x3082, [channel, level]);
  }

  // Confirmed read+write on hardware (native client, not webble itself),
  // both flags -- including the EVENT cascade on 0x3081/0x3082 noted above.
  async getStemAiEnabled() { return (await this._getByte(0x3085, "0x3085")) !== 0; }
  async setStemAiEnabled(enabled) { return this.writeFeature(0x3085, [enabled ? 1 : 0]); }
  async getStemKaraokeEnabled() { return (await this._getByte(0x3080, "0x3080")) !== 0; }
  async setStemKaraokeEnabled(enabled) { return this.writeFeature(0x3080, [enabled ? 1 : 0]); }

  /** NOT confirmed: the native client's Trio acked this GET with no reply at
   * all, same empty-ack behavior as pickup_type/stem_channel_* above --
   * expect request() to time out. The hardware preset buttons' tone list,
   * read-only. The query's value byte (0x03) is a fixed argument observed
   * in bandbox-stagehand's capture, not a channel. */
  async getFavoritePresets() {
    const resp = await this.request(buildFrame(0x3448, [0x03]), "0x3449");
    const feature = (resp.features || []).find(f => f.id === "0x3449");
    if (!feature) throw new Error("no 0x3449 feature in response");
    const b = hexToBytes(feature.valueHex);
    const count = b[1];
    return Array.from(b.slice(2, 2 + count));
  }
}
