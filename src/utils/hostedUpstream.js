const { upstreamUrl, upstreamKey } = require('../config/hostedAi');

/**
 * The real provider adapter: sends one Attempt's upstream body and gives back the raw reply bytes.
 *
 * Nothing here logs: request and reply bodies hold player text.
 */

/** A failed connection, or a reply body dropped during the read. */
class ProviderNetworkError extends Error {
  constructor(cause) {
    super('network', { cause });
  }
}

// The messages Node's fetch gives a failed connection and a dropped body.
const isNetworkError = (error) => error instanceof TypeError && ['fetch failed', 'terminated'].includes(error.message);

/** A network failure as its tagged error, and every other error as the same object. */
const tagged = (error) => (isNetworkError(error) ? new ProviderNetworkError(error) : error);

async function* chunksOf(body) {
  try {
    for await (const chunk of body) yield chunk;
  } catch (error) {
    throw tagged(error);
  }
}

/**
 * Send one Attempt. The URL and the key are read on each send, so an environment change applies to the next one.
 *
 * @param {object} body - The upstream request body
 * @param {AbortSignal} signal - Aborts the send and the read
 * @returns {Promise<{status: number, chunks: AsyncIterable<Uint8Array>|null}>} `chunks` is null for a non-success reply,
 *   whose body is already canceled
 */
const fetchProvider = async (body, signal) => {
  let response;
  try {
    response = await fetch(upstreamUrl(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${upstreamKey()}` },
      body: JSON.stringify(body),
      signal
    });
  } catch (error) {
    throw tagged(error);
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { status: response.status, chunks: null };
  }

  return { status: response.status, chunks: chunksOf(response.body) };
};

module.exports = { fetchProvider, ProviderNetworkError };
