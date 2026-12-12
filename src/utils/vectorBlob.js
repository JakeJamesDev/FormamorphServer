/** Vectors as SQLite blobs. */

const toBlob = (vector) => (vector ? Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength) : null);
const fromBlob = (blob) => (blob ? new Float32Array(new Uint8Array(blob).buffer) : null);

module.exports = { fromBlob, toBlob };
