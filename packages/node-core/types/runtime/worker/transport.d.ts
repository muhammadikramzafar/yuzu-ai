/**
 * @typedef {object} FetchTransportOptions
 * @property {typeof fetch} [fetch] default globalThis.fetch
 */
/**
 * Reads at most `cap` bytes of a body, then cancels the stream.
 * @param {ReadableStream<Uint8Array>|null} body
 * @param {number} cap
 * @returns {Promise<Uint8Array>}
 */
export function readBodyCapped(body: ReadableStream<Uint8Array> | null, cap: number): Promise<Uint8Array>;
/** @typedef {import('../../http/transport.js').OutRequest} OutRequest */
/** @typedef {import('../../http/transport.js').OutResponse} OutResponse */
/** @typedef {OutResponse & { bytes?: Uint8Array }} FetchOutResponse */
/** POST responses are capped here unless the request sets maxBytes. */
export const POST_MAX_BYTES: 8000000;
export const PINNING_NOT_SUPPORTED: "pinning not supported";
export class FetchTransport {
    /**
     * @param {FetchTransportOptions} [opts]
     */
    constructor(opts?: FetchTransportOptions);
    /**
     * @param {OutRequest} req
     * @returns {Promise<FetchOutResponse>}
     */
    send(req: OutRequest): Promise<FetchOutResponse>;
    #private;
}
export type FetchTransportOptions = {
    /**
     * default globalThis.fetch
     */
    fetch?: typeof fetch | undefined;
};
export type OutRequest = import("../../http/transport.js").OutRequest;
export type OutResponse = import("../../http/transport.js").OutResponse;
export type FetchOutResponse = OutResponse & {
    bytes?: Uint8Array;
};
