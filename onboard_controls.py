"""Named BandBox onboard controls derived from JBL One 2.7.9.

Pure request builders and feature-value decoders; no transport or I/O. Read
requests do not enter app pages. In particular, the app's looper page-entry
flow discards recorded audio and is deliberately not reproduced here.

The caller must validate frame status, reassemble fragments, correlate a direct
response after its request, and check device support. Matching a value here
does not establish transport causality or make an ACK a state observation.
See evidence/onboard-tools-protocol.md for source locations and limitations.
"""

from decimal import Decimal, InvalidOperation
import math
import struct


DRUM_PATTERNS = {
    "blues_1": 4, "blues_2": 5, "country": 6, "funk": 7,
    "metal": 8, "pop": 9, "punk": 10, "rnb": 11,
    "reggae": 12, "rock_1": 13, "rock_2": 14, "jazz": 15,
}
METRONOME_METERS = {"2/4": 0, "3/4": 1, "4/4": 2, "6/8": 3}
TUNER_MODES = {"auto": 0, **{f"string_{n}": n for n in range(1, 7)}}
TUNER_INSTRUMENTS = {
    "guitar_3_plus_3": 0, "guitar_6_in_line": 1,
    "bass_4_string": 2, "ukulele": 3,
}
TUNER_TUNINGS = {
    "standard": 0, "drop_d": 1, "full_step_down": 2, "half_step_up": 3,
    "open_c": 4, "open_d": 5, "open_e": 6, "open_f": 7, "open_g": 8,
    "open_a": 9, "drop_c_sharp": 10, "drop_c_sharp_alt_1": 11,
    "drop_c": 13, "drop_b": 14, "drop_a": 15, "dadgad": 16,
    "half_step_down": 17, "bass_standard": 18, "bass_drop_d": 19,
    "bass_drop_c": 20, "bass_bead": 32, "bass_full_step_down": 33,
    "bass_half_step_down": 34, "ukulele_standard": 25, "ukulele_low_g": 26,
    "ukulele_traditional": 35, "ukulele_english": 36, "ukulele_canadian": 28,
    "ukulele_baritone": 37, "ukulele_slide": 38, "ukulele_slack_key": 39,
}
LOOPER_PLAYBACK = {"stop": 0, "play": 1, "pause": 2, "resume": 3}
LOOPER_RECORDING = {
    "stop": 0, "start_first": 1, "start_second": 2, "start_third": 3,
    "undo": 4, "discard": 5, "cancel": 6,
}
INPUT_TYPES = {"unknown": 0, "mic": 1, "guitar": 2, "line_in": 3, "aux_instrument": 4}
PAGES = {"tuner": 1, "looper": 2, "drum": 3, "metronome": 4}
PAGE_STATES = {"not_in_use": 0, "device_in_use": 1, "app_in_use": 2}
SUPPORTED_FEATURES = {
    1: "chromatic_tuning", 2: "drum", 3: "looper_drum_mode",
    4: "looper_metronome_mode", 5: "output_phone_mode", 6: "output_usb_drive_mode",
    7: "scales", 8: "stereo", 9: "ukulele_tuner", 10: "looper",
    11: "three_level_guitar_gain", 12: "ai_track_type_bass", 13: "output_pc",
    14: "aux_out_setting",
}
DI_OUTPUT_LOCATIONS = {"phone": 0, "flash_drive": 1, "computer": 2}
PICKUP_TYPES = {"single_coil": 0, "active": 1, "passive_humbucker": 2}
ACTIVE_AUDIO_SOURCES = {0: "none", 1: "bluetooth", 2: "aux", 3: "usb_drive", 7: "computer"}
STEM_CHANNEL_TYPES = {"off": 0, "guitar": 1, "vocals": 2, "drums": 3}

# Only IV5Read / IV5WriteRead features appear in ordinary GET builders.
_READ_FEATURES = {
    "drum_enabled": 0x3000, "drum_bpm": 0x3001, "drum_pattern": 0x3002,
    "metronome_enabled": 0x3040, "metronome_bpm": 0x3041, "metronome_meter": 0x3042,
    "tuner_enabled": 0x3100, "tuner_mode": 0x3101, "tuner_instrument": 0x3102,
    "tuner_reference_hz": 0x3103, "tuner_tuning": 0x3104, "tuner_chromatic": 0x3107,
    "looper_recording_state": 0x3140, "looper_signal_interval": 0x3141,
    "looper_recorded_length": 0x3143, "looper_playback": 0x3145,
    "looper_position_ms": 0x3146, "looper_bars": 0x3147,
    "looper_layer_count": 0x3148, "looper_estimated_duration_ms": 0x314A,
    "looper_time_left_ms": 0x314B, "supported_features": 0x3805,
    # Added from examining the independent, MIT-licensed bandbox-stagehand
    # project's hardware-observed BLE captures of a Trio (not yet confirmed
    # against our own hardware -- see docs/protocol.md).
    "music_source_volume": 0x2D42, "music_source_muted": 0x2D41,
    "pitch_shift": 0x30C1, "di_output_location": 0x3180, "di_direct_monitor": 0x3187,
    "usb_status": 0x200A, "active_audio_source": 0x0BA1,
    "mic1_delay": 0x0C09, "mic1_reverb": 0x0C0A, "mic1_sensitivity": 0x0C0C,
    "mic2_delay": 0x0C0D, "mic2_reverb": 0x0C0E, "mic2_sensitivity": 0x0C10,
    "stem_ai_enabled": 0x3085, "stem_karaoke_enabled": 0x3080,
}
_BOOL_CONTROLS = {"drum_enabled", "metronome_enabled", "tuner_enabled", "tuner_chromatic",
                  "di_direct_monitor", "stem_ai_enabled", "stem_karaoke_enabled"}
_ENUM_CONTROLS = {
    "drum_pattern": DRUM_PATTERNS, "metronome_meter": METRONOME_METERS,
    "tuner_mode": TUNER_MODES, "tuner_instrument": TUNER_INSTRUMENTS,
    "tuner_tuning": TUNER_TUNINGS, "looper_playback": LOOPER_PLAYBACK,
    "di_output_location": DI_OUTPUT_LOCATIONS,
}
_BPM_CONTROLS = {"drum_bpm", "metronome_bpm"}
# Plain single-byte ranges, confirmed on a Trio by examining bandbox-stagehand
# (0-32 knob steps for the music source; 0-12 for the mic Delay/Reverb knobs).
_RANGE_CONTROLS = {
    "music_source_volume": (0, 32), "mic1_delay": (0, 12), "mic1_reverb": (0, 12),
    "mic2_delay": (0, 12), "mic2_reverb": (0, 12),
}
# Signed semitones; only -3..+3 was exercised in that project's capture, which
# noted the app's picker may allow up to +-5 -- unconfirmed, so not assumed here.
_SIGNED_CONTROLS = {"pitch_shift": (-3, 3)}
# music_source_muted, usb_status, and active_audio_source are read-only: the
# official app is reported to never write them for this amp either.
SETTABLE_CONTROLS = tuple(sorted(_BOOL_CONTROLS | _ENUM_CONTROLS.keys() | _BPM_CONTROLS
                                 | _RANGE_CONTROLS.keys() | _SIGNED_CONTROLS.keys()
                                 | {"tuner_reference_hz"}))
READABLE_CONTROLS = tuple(sorted(_READ_FEATURES.keys() | {
    "channel_input", "channel_volume", "master_volume", "page_in_use",
    "pickup_type", "favorite_presets", "stem_channel_type", "stem_channel_volume",
}))


def describe_controls() -> dict:
    """Return a fresh JSON-serializable catalog of the closed named API.

    Setter schemas describe accepted input, not firmware capability promises.
    Read-only ranges describe wire storage where the UI range is unverified.
    """
    readable = {}
    settable = {}
    for name in READABLE_CONTROLS:
        readable[name] = {"arguments": {}, "setting_write": False}
        if name in _READ_FEATURES:
            readable[name]["feature"] = _READ_FEATURES[name]
    for name in SETTABLE_CONTROLS:
        if name in _BOOL_CONTROLS:
            schema = {"type": "boolean"}
        elif name in _BPM_CONTROLS:
            schema = {"type": "integer", "minimum": 30, "maximum": 240, "unit": "bpm"}
        elif name in _ENUM_CONTROLS:
            schema = {"type": "string", "enum": list(_ENUM_CONTROLS[name])}
        elif name in _RANGE_CONTROLS:
            low, high = _RANGE_CONTROLS[name]
            schema = {"type": "integer", "minimum": low, "maximum": high}
        elif name in _SIGNED_CONTROLS:
            low, high = _SIGNED_CONTROLS[name]
            schema = {"type": "integer", "minimum": low, "maximum": high, "unit": "semitones",
                      "note": "confirmed range only; the app's picker may allow more"}
        else:
            schema = {"type": "number", "minimum": 420.0, "maximum": 460.0,
                      "multipleOf": 0.1, "unit": "Hz", "wire_scale": "integer tenths of Hz"}
        settable[name] = {"value": schema, "feature": _READ_FEATURES[name], "setting_write": True}
        readable[name]["value_description"] = dict(schema)
    readonly_values = {
        "music_source_muted": {"type": "boolean"},
        "usb_status": {"type": "object", "fields": ["inserted", "source_raw"],
                       "note": "source_raw meaning beyond computer(7)/flash_drive(3) is unconfirmed"},
        "active_audio_source": {"type": "integer", "known_values": dict(ACTIVE_AUDIO_SOURCES)},
        "mic1_sensitivity": {"type": "number", "unit": "not_verified"},
        "mic2_sensitivity": {"type": "number", "unit": "not_verified"},
        "pickup_type": {"type": "string", "enum": list(PICKUP_TYPES)},
        "favorite_presets": {"type": "array", "items": "preset_id"},
        "stem_channel_type": {"type": "string", "enum": list(STEM_CHANNEL_TYPES)},
        "stem_channel_volume": {"type": "integer", "minimum": 0, "maximum": 32},
        "looper_recording_state": {"type": "integer", "known_values": dict(LOOPER_RECORDING)},
        "looper_signal_interval": {"type": "integer", "unit": "not_verified", "wire_bits": 16},
        "looper_recorded_length": {"type": "integer", "unit": "ms", "wire_bits": 16},
        "looper_position_ms": {"type": "integer", "unit": "ms", "wire_bits": 16},
        "looper_bars": {"type": "integer", "unit": "bars",
                        "ui_choices": [1, 2, 4, 8, 12, 16, 24, 32], "write_available": False},
        "looper_layer_count": {"type": "integer", "unit": "layers", "wire_bits": 8},
        "looper_estimated_duration_ms": {"type": "integer", "unit": "ms", "wire_bits": 32},
        "looper_time_left_ms": {"type": "integer", "unit": "ms", "wire_bits": 32},
        "supported_features": {"type": "array", "items": "capability ID and known name; unknown IDs retained",
                               "known_values": dict(SUPPORTED_FEATURES)},
        "channel_input": {"type": "object", "fields": ["channel", "plugged", "input_type", "input_type_name"]},
        "channel_volume": {"type": "integer", "unit": "not_verified", "wire_bits": 8, "ui_range_verified": False},
        "master_volume": {"type": "integer", "unit": "not_verified", "wire_bits": 8, "ui_range_verified": False},
        "page_in_use": {"type": "object", "states": dict(PAGE_STATES)},
    }
    for name, description in readonly_values.items():
        readable[name]["value_description"] = description
    for name in ("channel_input", "channel_volume"):
        readable[name]["arguments"]["channel"] = {"type": "integer", "minimum": 1, "maximum": 4, "required": True}
    readable["channel_volume"]["arguments"]["input_type"] = {"type": "string", "enum": list(INPUT_TYPES), "required": True}
    readable["page_in_use"]["arguments"]["page"] = {"type": "string", "enum": list(PAGES), "required": True}
    readable["master_volume"]["scope"] = {"channel": 0, "input_type": "unknown"}
    readable["pickup_type"]["arguments"]["channel"] = {"type": "integer", "enum": [1, 3], "required": True}
    readable["stem_channel_type"]["arguments"]["channel"] = {"type": "integer", "enum": [1, 2], "required": True}
    readable["stem_channel_volume"]["arguments"]["channel"] = {"type": "integer", "enum": [1, 2, 3], "required": True}
    for name, query_feature, response_feature in (
        ("channel_input", 0x3400, 0x3401), ("channel_volume", 0x3405, 0x3406),
        ("master_volume", 0x3405, 0x3406), ("page_in_use", 0x3803, 0x3804),
        ("pickup_type", 0x3402, 0x3403), ("favorite_presets", 0x3448, 0x3449),
        ("stem_channel_type", 0x3083, 0x3081), ("stem_channel_volume", 0x3084, 0x3082),
    ):
        readable[name].update(feature=query_feature, response_feature=response_feature)
    return {
        "source": "JBL One 2.7.9 APK; check actual device capabilities before use. "
                  "music_source_volume, music_source_muted, pitch_shift, "
                  "di_output_location, di_direct_monitor, usb_status, "
                  "active_audio_source, mic1/mic2 delay/reverb/sensitivity, "
                  "pickup_type, and favorite_presets come from examining the "
                  "independent, MIT-licensed bandbox-stagehand project's "
                  "hardware captures of a Trio, not yet confirmed on our own "
                  "hardware -- see docs/protocol.md.",
        "readable_controls": readable,
        "settable_controls": settable,
        "limitations": [
            "Only exact named choices are accepted by setters; enum integers are not accepted.",
            "Known read enums and ranges are descriptive; unknown/out-of-range read values remain visible.",
            "Tuner tuning should match the chosen instrument; these setters do not change other settings automatically.",
            "Use the separate guarded MCP tools for recording, bars and mixer volume. Mixer EQ, page ownership and destructive writes are not exposed.",
            "A response match still requires the caller to verify transport status and request causality.",
        ],
    }


def _enum_value(value, choices: dict, name: str) -> int:
    if not isinstance(value, str) or value not in choices:
        raise ValueError(f"{name} must be one of: {', '.join(choices)}")
    return choices[value]


def _integer(value, lower: int, upper: int, name: str) -> int:
    if type(value) is not int or not lower <= value <= upper:
        raise ValueError(f"{name} must be an integer from {lower} to {upper}")
    return value


def _request(action: str, command: int, feature: int, response_feature: int,
             setting_write: bool, value: bytes | None = None) -> dict:
    result = {"action": action, "command": command, "feature": feature,
              "setting_write": setting_write, "response_feature": response_feature}
    if value is not None:
        result["value_hex"] = value.hex().upper()
    return result


def build_read(control: str, *, channel: int | None = None,
               input_type: str | None = None, page: str | None = None) -> dict:
    """Build one named read; parameterized query features use command 2.

    Channel inputs are 1..4. For channel volume, first read its current input
    type, then pass its named input_type. Master volume has its own fixed
    scope [Master=0, Unknown=0]. These requests never change a setting.
    """
    if not isinstance(control, str) or control not in READABLE_CONTROLS:
        raise ValueError("unknown or unsupported read control")
    if control in _READ_FEATURES:
        if any(arg is not None for arg in (channel, input_type, page)):
            raise ValueError("this read does not accept channel, input_type, or page")
        feature = _READ_FEATURES[control]
        return _request(f"read_{control}", 1, feature, feature, False)
    if control == "master_volume":
        if any(arg is not None for arg in (channel, input_type, page)):
            raise ValueError("master_volume has a fixed scope")
        return _request("read_master_volume", 2, 0x3405, 0x3406, False, b"\x00\x00")
    if control == "page_in_use":
        if channel is not None or input_type is not None:
            raise ValueError("page_in_use does not accept channel or input_type")
        func = _enum_value(page, PAGES, "page")
        return _request("read_page_in_use", 2, 0x3803, 0x3804, False, bytes([func]))
    if control == "favorite_presets":
        if any(arg is not None for arg in (channel, input_type, page)):
            raise ValueError("favorite_presets does not accept channel, input_type, or page")
        return _request("read_favorite_presets", 2, 0x3448, 0x3449, False, b"\x03")
    if control == "pickup_type":
        if input_type is not None or page is not None:
            raise ValueError("pickup_type does not accept input_type or page")
        if channel not in (1, 3):
            raise ValueError("pickup_type channel must be 1 or 3 (guitar channels)")
        return _request("read_pickup_type", 2, 0x3402, 0x3403, False, bytes([channel]))
    if control == "stem_channel_type":
        if input_type is not None or page is not None:
            raise ValueError("stem_channel_type does not accept input_type or page")
        if channel not in (1, 2):
            raise ValueError("stem_channel_type channel must be 1 or 2")
        return _request("read_stem_channel_type", 2, 0x3083, 0x3081, False, bytes([channel]))
    if control == "stem_channel_volume":
        if input_type is not None or page is not None:
            raise ValueError("stem_channel_volume does not accept input_type or page")
        if channel not in (1, 2, 3):
            raise ValueError("stem_channel_volume channel must be 1, 2, or 3 (3 = Others)")
        return _request("read_stem_channel_volume", 2, 0x3084, 0x3082, False, bytes([channel]))
    if page is not None:
        raise ValueError("channel reads do not accept page")
    ch = _integer(channel, 1, 4, "channel")
    if control == "channel_input":
        if input_type is not None:
            raise ValueError("channel_input does not accept input_type")
        return _request("read_channel_input", 2, 0x3400, 0x3401, False, bytes([ch]))
    kind = _enum_value(input_type, INPUT_TYPES, "input_type")
    return _request("read_channel_volume", 2, 0x3405, 0x3406, False, bytes([ch, kind]))


def build_set(control: str, value) -> dict:
    """Build one validated setting change, without saving a preset or loop.

    Tuner reference accepts numeric Hz at 0.1-Hz resolution. Other numeric
    settings require integer values; enum settings require the named choice.
    Recording, bars, page claims, signal interval, mixer, EQ, and destructive
    operations are intentionally unavailable pending their additional proof.
    """
    if not isinstance(control, str) or control not in SETTABLE_CONTROLS:
        raise ValueError("unsupported or unverified setting; no request created")
    if control in _BOOL_CONTROLS:
        if type(value) is not bool:
            raise ValueError(f"{control} must be a boolean")
        encoded = bytes([int(value)])
    elif control in _BPM_CONTROLS:
        encoded = bytes([_integer(value, 30, 240, "BPM")])
    elif control in _ENUM_CONTROLS:
        encoded = bytes([_enum_value(value, _ENUM_CONTROLS[control], control)])
    elif control in _RANGE_CONTROLS:
        low, high = _RANGE_CONTROLS[control]
        encoded = bytes([_integer(value, low, high, control)])
    elif control in _SIGNED_CONTROLS:
        low, high = _SIGNED_CONTROLS[control]
        encoded = struct.pack("<b", _integer(value, low, high, control))
    else:
        if type(value) not in (int, float, Decimal):
            raise ValueError("tuner reference must be numeric Hz")
        try:
            hz = Decimal(str(value))
            raw = hz * 10
            if not hz.is_finite() or not 420 <= hz <= 460 or raw != raw.to_integral_value():
                raise ValueError("tuner reference must be 420.0..460.0 Hz in 0.1-Hz steps")
            encoded = struct.pack("<H", int(raw))
        except InvalidOperation as exc:
            raise ValueError("invalid tuner reference") from exc
    feature = _READ_FEATURES[control]
    return _request(f"set_{control}", 2, feature, feature, True, encoded)


# Settable but channel-scoped, so it does not fit build_set's single-value
# signature (mirrors mixer_controls.py's separate channel-scoped builder).
def build_set_pickup_type(channel: int, pickup_type: str) -> dict:
    """Select a guitar input's pickup type; a direct choice, no baseline read.

    From examining bandbox-stagehand's hardware captures of a Trio -- not yet
    confirmed on our own hardware. Only guitar channels (1 or 3) have one.
    """
    if channel not in (1, 3):
        raise ValueError("pickup_type channel must be 1 or 3 (guitar channels)")
    kind = _enum_value(pickup_type, PICKUP_TYPES, "pickup_type")
    return _request("set_pickup_type", 2, 0x3403, 0x3403, True, bytes([channel, kind]))


def build_set_stem_channel_type(channel: int, stem_type: str) -> dict:
    """Select a STEM AI channel's source (channel 1 or 2 only); a direct choice.

    From examining bandbox-stagehand's hardware captures of a Trio -- not yet
    confirmed on our own hardware. Only one channel may hold a given type at
    once; the device is expected to move it off the other channel itself.
    """
    if channel not in (1, 2):
        raise ValueError("stem_channel_type channel must be 1 or 2")
    kind = _enum_value(stem_type, STEM_CHANNEL_TYPES, "stem_type")
    return _request("set_stem_channel_type", 2, 0x3081, 0x3081, True, bytes([channel, kind]))


def build_set_stem_channel_volume(channel: int, level: int) -> dict:
    """Set a STEM AI channel's volume in raw steps 0..32 (channel 3 = Others).

    From examining bandbox-stagehand's hardware captures of a Trio -- not yet
    confirmed on our own hardware.
    """
    if channel not in (1, 2, 3):
        raise ValueError("stem_channel_volume channel must be 1, 2, or 3 (3 = Others)")
    level = _integer(level, 0, 32, "level")
    return _request("set_stem_channel_volume", 2, 0x3082, 0x3082, True, bytes([channel, level]))


def _length(value: bytes, expected: int) -> None:
    if len(value) != expected:
        raise ValueError(f"feature requires exactly {expected} value bytes")


def _bool(value: int) -> bool:
    if value not in (0, 1):
        raise ValueError("noncanonical boolean byte")
    return bool(value)


def _name(choices: dict, value: int) -> str | None:
    return next((name for name, number in choices.items() if number == value), None)


def decode_response(feature: int, value: bytes) -> dict:
    """Decode one complete feature value; preserve unknown enum/capability IDs.

    This also decodes unsolicited tuner/looper measurements and beat events.
    Their IV5Payload classes do not prove that they support a GET request.
    Units absent from the APK field names remain explicitly unverified.
    """
    if type(feature) is not int or not isinstance(value, bytes):
        raise TypeError("feature must be int and value must be bytes")
    result = {"feature": feature, "raw_hex": value.hex().upper()}
    control = next((name for name, number in _READ_FEATURES.items() if number == feature), None)
    if control is not None:
        result["control"] = control
    if control in _BOOL_CONTROLS:
        _length(value, 1)
        result["value"] = _bool(value[0])
    elif control in _ENUM_CONTROLS or feature == 0x3140:
        _length(value, 1)
        choices = LOOPER_RECORDING if feature == 0x3140 else _ENUM_CONTROLS[control]
        result.update(value=value[0], name=_name(choices, value[0]))
    elif control in _BPM_CONTROLS:
        _length(value, 1)
        result.update(value=value[0], unit="bpm", within_ui_range=30 <= value[0] <= 240)
    elif control in _RANGE_CONTROLS:
        _length(value, 1)
        low, high = _RANGE_CONTROLS[control]
        result.update(value=value[0], within_ui_range=low <= value[0] <= high)
    elif control in _SIGNED_CONTROLS:
        _length(value, 1)
        low, high = _SIGNED_CONTROLS[control]
        signed = struct.unpack("<b", value)[0]
        result.update(value=signed, unit="semitones", within_confirmed_range=low <= signed <= high)
    elif feature == 0x2D41:
        _length(value, 1)
        result["value"] = _bool(value[0])
    elif feature == 0x30C0:
        # EVENT-only (see docs/protocol.md): no GET was confirmed for this
        # feature, so it has no "control" name and is not in READABLE_CONTROLS.
        _length(value, 1)
        result["value"] = _bool(value[0])
    elif feature == 0x200A:
        _length(value, 1)
        result.update(inserted=bool(value[0] & 0x80), source_raw=value[0] & 0x7F)
    elif feature == 0x0BA1:
        _length(value, 1)
        result.update(value=value[0], name=ACTIVE_AUDIO_SOURCES.get(value[0]))
    elif feature == 0x31C3:
        # Decode-only: examining bandbox-stagehand found no working GET for
        # this feature ("SET 0x31C2 = ch is accepted but sends no event; no
        # way found to read it on connect"), so there is no verified
        # request/response round trip to build a guarded setter on -- this
        # only interprets an EVENT that arrives on its own (e.g. a knob
        # turned by hand). Not in _READ_FEATURES/READABLE_CONTROLS, and no
        # build_set path is offered; not yet confirmed on our own hardware.
        _length(value, 14)
        bass, mid, treble = struct.unpack("<fff", value[2:])
        if not all(math.isfinite(n) for n in (bass, mid, treble)):
            raise ValueError("non-finite mic/line EQ")
        result.update(channel=value[0], input_type=value[1], input_type_name=_name(INPUT_TYPES, value[1]),
                      bass_db=bass, mid_db=mid, treble_db=treble, unit="dB_unverified")
    elif feature in (0x0C0C, 0x0C10):
        _length(value, 4)
        number = struct.unpack("<f", value)[0]
        if not math.isfinite(number):
            raise ValueError("non-finite mic sensitivity")
        result.update(value=number, unit="not_verified")
    elif feature == 0x3403:
        _length(value, 2)
        result.update(channel=value[0], value=value[1], name=_name(PICKUP_TYPES, value[1]))
    elif feature == 0x3081:
        _length(value, 2)
        result.update(channel=value[0], value=value[1], name=_name(STEM_CHANNEL_TYPES, value[1]))
    elif feature == 0x3082:
        _length(value, 2)
        result.update(channel=value[0], value=value[1], within_ui_range=0 <= value[1] <= 32)
    elif feature == 0x3449:
        if len(value) < 2 or len(value) != 2 + value[1]:
            raise ValueError("favorite_presets reply length does not match its count byte")
        result.update(count=value[1], preset_ids=list(value[2:]))
    elif feature == 0x3103:
        _length(value, 2)
        raw = int.from_bytes(value, "little")
        result.update(value=raw / 10, raw_value=raw, unit="Hz", within_ui_range=4200 <= raw <= 4600)
    elif feature in (0x3147, 0x3148):
        _length(value, 1)
        result["value"] = value[0]
        if feature == 0x3147:
            result["within_ui_choices"] = value[0] in (1, 2, 4, 8, 12, 16, 24, 32)
    elif feature in (0x3141, 0x3143, 0x3146, 0x3149, 0x314A, 0x314B):
        _length(value, 4 if feature in (0x314A, 0x314B) else 2)
        result["value"] = int.from_bytes(value, "little")
        result["unit"] = "ms" if feature in (0x3143, 0x3146, 0x3149, 0x314A, 0x314B) else "not_verified"
    elif feature == 0x3805:
        result["capabilities"] = [{"id": number, "name": SUPPORTED_FEATURES.get(number)} for number in value]
    elif feature == 0x3401:
        _length(value, 3)
        result.update(channel=value[0], plugged=_bool(value[1]), input_type=value[2], input_type_name=_name(INPUT_TYPES, value[2]))
    elif feature == 0x3406:
        _length(value, 3)
        result.update(channel=value[0], input_type=value[1], input_type_name=_name(INPUT_TYPES, value[1]), value=value[2], unit="not_verified")
    elif feature == 0x3804:
        _length(value, 2)
        result.update(page=value[0], page_name=_name(PAGES, value[0]), state=value[1], state_name=_name(PAGE_STATES, value[1]))
    elif feature == 0x3106:
        _length(value, 10)
        frequency, mode, measurement, signal = struct.unpack("<fBfB", value)
        if not math.isfinite(frequency) or not math.isfinite(measurement):
            raise ValueError("non-finite tuner measurement")
        result.update(frequency=frequency, tuner_mode=mode, tuner_mode_name=_name(TUNER_MODES, mode),
                      result=measurement, result_unit="not_verified", has_signal=_bool(signal))
    elif feature == 0x3142:
        _length(value, 4)
        signal = struct.unpack("<f", value)[0]
        if not math.isfinite(signal):
            raise ValueError("non-finite looper signal")
        result.update(value=signal, unit="not_verified")
    elif feature in (0x3003, 0x3043):
        _length(value, 0)
        result["event"] = "drum_tap" if feature == 0x3003 else "metronome_tap"
    else:
        raise ValueError("unsupported response feature")
    return result


def response_matches(request: dict, feature: int, value: bytes) -> bool:
    """Match a decoded feature to its named request, without transport claims.

    A setting change requires the exact device value, not merely an ACK.
    Parameterized reads require their channel/input/page prefix to match.
    The caller is responsible for reply freshness and request/response order.
    """
    try:
        if type(feature) is not int or feature != request["response_feature"]:
            return False
        decode_response(feature, value)
        if request["setting_write"] is True:
            settable_actions = ({f"set_{name}" for name in SETTABLE_CONTROLS}
                                | {"set_pickup_type", "set_stem_channel_type", "set_stem_channel_volume"})
            return request["action"] in settable_actions and value == bytes.fromhex(request["value_hex"])
        if request["setting_write"] is not False:
            return False
        action = request["action"]
        if action in ("read_channel_input", "read_channel_volume", "read_master_volume", "read_page_in_use",
                      "read_pickup_type", "read_favorite_presets",
                      "read_stem_channel_type", "read_stem_channel_volume"):
            return request["command"] == 2 and value.startswith(bytes.fromhex(request["value_hex"]))
        return (request["command"] == 1 and action.startswith("read_")
                and _READ_FEATURES.get(action[5:]) == feature == request["feature"])
    except (KeyError, TypeError, ValueError):
        return False
