'use strict';
// Разбор XINPUT_STATE (16 байт) без koffi: [0..3] dwPacketNumber, [4..5] wButtons; триггеры и стики не читаем.
const STATE_SIZE = 16;

const decodeState = (buf) => ({ packet: buf.readUInt32LE(0), buttons: buf.readUInt16LE(4) });

module.exports = { decodeState, STATE_SIZE };
