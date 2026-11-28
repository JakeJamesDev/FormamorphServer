// The uncompressed byte size of a body. The proxy compresses the response and drops Content-Length.
const CONTENT_SIZE_HEADER = 'X-Content-Size';

module.exports = { CONTENT_SIZE_HEADER };
